import {
  Bold,
  CheckSquare,
  Code,
  Columns2,
  Copy,
  Download,
  Eye,
  FileDown,
  FolderOutput,
  Heading1,
  Heading2,
  Italic,
  Link2,
  List,
  Pencil,
  Pin,
  Quote,
  Trash2,
} from 'lucide-react';
import {
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MarkdownPreview } from '@/components/ui/markdown-preview';
import { NoteBacklinksBar } from '@/features/notes/components/NoteBacklinksBar';
import { NoteFrontmatterBar } from '@/features/notes/components/NoteFrontmatterBar';
import { NoteHighlightInsertPopover } from '@/features/notes/components/NoteHighlightInsertPopover';
import { NoteWikilinkMenu } from '@/features/notes/components/NoteWikilinkMenu';
import type { NoteAutosaveStatus } from '@/features/notes/lib/noteAutosaveQueue';
import {
  applyWikilinkSuggestion,
  detectActiveWikilinkQuery,
  filterWikilinkSuggestions,
  type WikilinkSuggestion,
} from '@/features/notes/lib/wikilinkAutocomplete';
import { cn } from '@/lib/utils';
import type { NoteMetaWithItem, PomodoroBookOption } from '@/types/domain';

export type NoteEditorViewMode = 'edit' | 'split' | 'preview';

export interface NoteDraft {
  id: string;
  title: string;
  content: string;
  folder: string;
  tags: string[];
  itemId: string | null;
}

interface NoteEditorPaneProps {
  noteId: string;
  backlinkTitle?: string;
  isPinned: boolean;
  draft: NoteDraft;
  deferredPreviewContent: string;
  viewMode: NoteEditorViewMode;
  saveStatus: NoteAutosaveStatus;
  tagInput: string;
  uniqueFolders: string[];
  noteOptions: ReadonlyArray<Pick<NoteMetaWithItem, 'id' | 'title' | 'folder'>>;
  bookOptions: PomodoroBookOption[];
  existingTitles: Set<string>;
  titleInputRef: RefObject<HTMLInputElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onViewModeChange: (mode: NoteEditorViewMode) => void;
  onRetrySave: () => void;
  onTogglePin: () => void;
  onExportSingle: () => void;
  onCopyMarkdown: () => void;
  onExportVault: () => void;
  onRequestDelete: () => void;
  onPatchDraft: (patch: Partial<Omit<NoteDraft, 'id'>>) => void;
  onTagInputChange: (value: string) => void;
  onAddTag: (raw: string) => void;
  onRemoveTag: (tag: string) => void;
  onInsertText: (
    snippet: string,
    wrapSelection?: { before: string; after: string },
  ) => void;
  onWikilinkClick: (target: string) => void;
  onToggleChecklist: (lineIndex: number, checked: boolean) => void;
  onOpenItem: (itemId: string) => void;
  onOpenReader: (itemId: string) => void;
  onSelectNote: (noteId: string) => void;
  onOpenBesideReader?: () => void;
}

export const NoteEditorPane = memo(function NoteEditorPane({
  noteId,
  backlinkTitle,
  isPinned,
  draft,
  deferredPreviewContent,
  viewMode,
  saveStatus,
  tagInput,
  uniqueFolders,
  noteOptions,
  bookOptions,
  existingTitles,
  titleInputRef,
  textareaRef,
  onViewModeChange,
  onRetrySave,
  onTogglePin,
  onExportSingle,
  onCopyMarkdown,
  onExportVault,
  onRequestDelete,
  onPatchDraft,
  onTagInputChange,
  onAddTag,
  onRemoveTag,
  onInsertText,
  onWikilinkClick,
  onToggleChecklist,
  onOpenItem,
  onOpenReader,
  onSelectNote,
  onOpenBesideReader,
}: NoteEditorPaneProps) {
  const menuId = useId();
  const [selection, setSelection] = useState<{ start: number; end: number }>({
    start: 0,
    end: 0,
  });
  const [isTextareaFocused, setIsTextareaFocused] = useState(false);
  const [dismissedTrigger, setDismissedTrigger] = useState<{
    start: number;
    query: string;
  } | null>(null);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(0);
  const [menuPosition, setMenuPosition] = useState<{
    top: number;
    left: number;
    openUpward?: boolean;
  }>({ top: 36, left: 24 });

  const activeWikilinkQuery = useMemo(() => {
    if (!isTextareaFocused || viewMode === 'preview') return null;
    return detectActiveWikilinkQuery(
      draft.content,
      selection.start,
      selection.end,
    );
  }, [isTextareaFocused, viewMode, draft.content, selection.start, selection.end]);

  const isWikilinkMenuOpen =
    activeWikilinkQuery !== null &&
    !(
      dismissedTrigger !== null &&
      dismissedTrigger.start === activeWikilinkQuery.start &&
      dismissedTrigger.query === activeWikilinkQuery.query
    );

  const wikilinkSuggestions = useMemo(() => {
    if (!isWikilinkMenuOpen || !activeWikilinkQuery) return [];
    return filterWikilinkSuggestions({
      query: activeWikilinkQuery.query,
      notes: noteOptions,
      books: bookOptions,
      excludeNoteId: noteId,
    });
  }, [isWikilinkMenuOpen, activeWikilinkQuery, noteOptions, bookOptions, noteId]);

  const clampedActiveIndex =
    wikilinkSuggestions.length > 0
      ? Math.min(activeSuggestionIndex, wikilinkSuggestions.length - 1)
      : 0;

  useEffect(() => {
    setActiveSuggestionIndex(0);
  }, [activeWikilinkQuery?.start, activeWikilinkQuery?.query]);

  useEffect(() => {
    setDismissedTrigger(null);
    setActiveSuggestionIndex(0);
  }, [noteId]);

  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const markerRef = useRef<HTMLSpanElement | null>(null);
  const mirrorStylesDirtyRef = useRef(true);
  const mirrorTextareaElRef = useRef<HTMLTextAreaElement | null>(null);
  const mirrorLineHeightRef = useRef(21);
  const lastCaretMeasureRef = useRef<{
    el: HTMLTextAreaElement;
    offset: number;
    prefixLen: number;
    prefixHash: number;
    scrollTop: number;
    scrollLeft: number;
    clientWidth: number;
    clientHeight: number;
  } | null>(null);
  const caretRafRef = useRef<number | null>(null);
  const pendingCaretRef = useRef<{
    el: HTMLTextAreaElement;
    offset: number;
  } | null>(null);

  const measureCaretNow = useCallback(
    (el: HTMLTextAreaElement, offset: number) => {
      if (typeof document === 'undefined' || !el.clientWidth || !el.clientHeight) {
        setMenuPosition((prev) =>
          prev.top === 40 && prev.left === 24 && !prev.openUpward
            ? prev
            : { top: 40, left: 24 },
        );
        return;
      }

      const scrollTop = el.scrollTop;
      const scrollLeft = el.scrollLeft;
      const clientWidth = el.clientWidth;
      const clientHeight = el.clientHeight;
      const prefix = el.value.slice(0, offset);
      let prefixHash = 2166136261;
      for (let i = 0; i < prefix.length; i += 1) {
        prefixHash ^= prefix.charCodeAt(i);
        prefixHash = Math.imul(prefixHash, 16777619);
      }

      const prevMeasure = lastCaretMeasureRef.current;
      if (
        !mirrorStylesDirtyRef.current &&
        prevMeasure &&
        prevMeasure.el === el &&
        prevMeasure.offset === offset &&
        prevMeasure.prefixLen === prefix.length &&
        prevMeasure.prefixHash === prefixHash &&
        prevMeasure.scrollTop === scrollTop &&
        prevMeasure.scrollLeft === scrollLeft &&
        prevMeasure.clientWidth === clientWidth &&
        prevMeasure.clientHeight === clientHeight
      ) {
        return;
      }

      let mirror = mirrorRef.current;
      let marker = markerRef.current;
      if (!mirror || !marker) {
        mirror = document.createElement('div');
        mirror.setAttribute('aria-hidden', 'true');
        mirror.style.position = 'fixed';
        mirror.style.top = '-9999px';
        mirror.style.left = '-9999px';
        mirror.style.visibility = 'hidden';
        mirror.style.pointerEvents = 'none';
        mirror.style.whiteSpace = 'pre-wrap';
        mirror.style.overflowWrap = 'break-word';
        marker = document.createElement('span');
        marker.textContent = '\u200b';
        mirror.appendChild(document.createTextNode(''));
        mirror.appendChild(marker);
        document.body.appendChild(mirror);
        mirrorRef.current = mirror;
        markerRef.current = marker;
        mirrorStylesDirtyRef.current = true;
      }

      if (mirrorStylesDirtyRef.current || mirrorTextareaElRef.current !== el) {
        const computed = window.getComputedStyle(el);
        const styleProps = [
          'boxSizing',
          'width',
          'paddingTop',
          'paddingRight',
          'paddingBottom',
          'paddingLeft',
          'borderTopWidth',
          'borderRightWidth',
          'borderBottomWidth',
          'borderLeftWidth',
          'fontStyle',
          'fontVariant',
          'fontWeight',
          'fontStretch',
          'fontSize',
          'lineHeight',
          'fontFamily',
          'letterSpacing',
          'wordSpacing',
          'tabSize',
        ] as const;
        for (const prop of styleProps) {
          mirror.style[prop] = computed[prop];
        }
        mirrorLineHeightRef.current = Number.parseFloat(computed.lineHeight) || 21;
        mirrorTextareaElRef.current = el;
        mirrorStylesDirtyRef.current = false;
      }

      const textNode = mirror.firstChild;
      if (textNode && textNode.nodeType === 3) {
        textNode.nodeValue = prefix;
      } else {
        mirror.insertBefore(document.createTextNode(prefix), marker);
      }

      const lineHeight = mirrorLineHeightRef.current;
      const markerTop = marker.offsetTop;
      const markerLeft = marker.offsetLeft;
      const rawTop = markerTop - scrollTop + lineHeight + 4;
      const rawLeft = markerLeft - scrollLeft;

      lastCaretMeasureRef.current = {
        el,
        offset,
        prefixLen: prefix.length,
        prefixHash,
        scrollTop,
        scrollLeft,
        clientWidth,
        clientHeight,
      };

      const menuWidth = 320;
      const maxLeft = Math.max(
        12,
        clientWidth - Math.min(menuWidth, clientWidth - 24) - 12,
      );
      const left = Math.min(Math.max(12, rawLeft), maxLeft);
      const openUpward = rawTop + 260 > clientHeight && markerTop - scrollTop > 220;
      const top = openUpward
        ? Math.max(12, markerTop - scrollTop - 6)
        : Math.min(Math.max(12, rawTop), Math.max(12, clientHeight - 64));

      setMenuPosition((prev) =>
        prev.top === top &&
        prev.left === left &&
        Boolean(prev.openUpward) === openUpward
          ? prev
          : { top, left, openUpward },
      );
    },
    [],
  );

  const updateCaretPosition = useCallback(
    (el: HTMLTextAreaElement, offset: number) => {
      pendingCaretRef.current = { el, offset };
      if (caretRafRef.current !== null) {
        return;
      }
      caretRafRef.current = window.requestAnimationFrame(() => {
        caretRafRef.current = null;
        const pending = pendingCaretRef.current;
        pendingCaretRef.current = null;
        if (pending) {
          measureCaretNow(pending.el, pending.offset);
        }
      });
    },
    [measureCaretNow],
  );

  useEffect(() => {
    const el = textareaRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        mirrorStylesDirtyRef.current = true;
      });
      observer.observe(el);
    }

    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    const handleFontsLoaded = () => {
      mirrorStylesDirtyRef.current = true;
    };
    fonts?.addEventListener?.('loadingdone', handleFontsLoaded);

    return () => {
      observer?.disconnect();
      fonts?.removeEventListener?.('loadingdone', handleFontsLoaded);
    };
  }, [textareaRef, viewMode]);

  useEffect(() => {
    return () => {
      if (caretRafRef.current !== null) {
        window.cancelAnimationFrame(caretRafRef.current);
        caretRafRef.current = null;
      }
      if (mirrorRef.current) {
        mirrorRef.current.remove();
        mirrorRef.current = null;
        markerRef.current = null;
      }
    };
  }, []);

  const handleTitleChange = useCallback(
    (title: string) => onPatchDraft({ title }),
    [onPatchDraft],
  );
  const handleFolderChange = useCallback(
    (folder: string) => onPatchDraft({ folder }),
    [onPatchDraft],
  );
  const handleItemIdChange = useCallback(
    (itemId: string | null) => onPatchDraft({ itemId }),
    [onPatchDraft],
  );
  const handleInsertHighlightSnippet = useCallback(
    (snippet: string) => onInsertText(snippet),
    [onInsertText],
  );

  const syncSelection = useCallback(
    (el: HTMLTextAreaElement) => {
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      setSelection({ start, end });
      const active = detectActiveWikilinkQuery(el.value, start, end);
      if (active) {
        updateCaretPosition(el, active.start);
      }
    },
    [updateCaretPosition],
  );

  const handleSelectWikilinkSuggestion = useCallback(
    (suggestion: WikilinkSuggestion) => {
      if (!activeWikilinkQuery) return;
      const { content: nextContent, cursorPosition } = applyWikilinkSuggestion(
        draft.content,
        activeWikilinkQuery,
        suggestion.title,
      );
      onPatchDraft({ content: nextContent });
      setSelection({ start: cursorPosition, end: cursorPosition });
      setDismissedTrigger(null);
      setActiveSuggestionIndex(0);

      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(cursorPosition, cursorPosition);
      });
    },
    [activeWikilinkQuery, draft.content, onPatchDraft, textareaRef],
  );

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div className="flex items-center gap-3">
          <div
            role="tablist"
            aria-label="Modo del editor"
            className="inline-flex items-center gap-0.5 rounded-lg border border-border/60 bg-secondary/50 p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'edit'}
              onClick={() => onViewModeChange('edit')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                viewMode === 'edit'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Pencil className="size-3" />
              <span>Editar</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'split'}
              onClick={() => onViewModeChange('split')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                viewMode === 'split'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Columns2 className="size-3" />
              <span>Dividido</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'preview'}
              onClick={() => onViewModeChange('preview')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                viewMode === 'preview'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Eye className="size-3" />
              <span>Vista previa</span>
            </button>
          </div>

          {saveStatus === 'error' ? (
            <button
              type="button"
              onClick={onRetrySave}
              className="font-mono text-[11px] text-destructive hover:underline"
            >
              Error al guardar · Reintentar
            </button>
          ) : (
            <span className="font-mono text-[11px] text-muted-foreground">
              {saveStatus === 'saving'
                ? 'Guardando...'
                : saveStatus === 'pending'
                  ? 'Sin guardar'
                  : 'Guardado'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {onOpenBesideReader ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              title="Abrir nota junto al lector en vista dividida"
              onClick={onOpenBesideReader}
              className="gap-1.5"
            >
              <Columns2 className="size-3.5 text-accent-brand" />
              <span className="hidden lg:inline">Junto al lector</span>
            </Button>
          ) : null}

          <Button
            type="button"
            variant={isPinned ? 'secondary' : 'ghost'}
            size="icon-xs"
            title={isPinned ? 'Desfijar nota' : 'Fijar nota arriba'}
            aria-label="Fijar nota"
            onClick={onTogglePin}
          >
            <Pin className={cn('size-3.5', isPinned && 'text-accent-brand')} />
          </Button>

          {draft.itemId ? (
            <NoteHighlightInsertPopover
              itemId={draft.itemId}
              onInsertSnippet={handleInsertHighlightSnippet}
            />
          ) : null}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="xs" className="gap-1.5">
                <Download className="size-3.5" />
                <span>Exportar</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem className="text-xs" onSelect={onExportSingle}>
                <FileDown className="size-3.5" />
                <span>Exportar nota (.md)</span>
              </DropdownMenuItem>
              <DropdownMenuItem className="text-xs" onSelect={onCopyMarkdown}>
                <Copy className="size-3.5" />
                <span>Copiar Markdown (Obsidian)</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-xs" onSelect={onExportVault}>
                <FolderOutput className="size-3.5" />
                <span>Exportar bóveda completa...</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Eliminar nota"
            title="Eliminar nota"
            onClick={onRequestDelete}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      <NoteFrontmatterBar
        titleInputRef={titleInputRef}
        title={draft.title}
        folder={draft.folder}
        itemId={draft.itemId}
        tags={draft.tags}
        tagInput={tagInput}
        uniqueFolders={uniqueFolders}
        bookOptions={bookOptions}
        onTitleChange={handleTitleChange}
        onFolderChange={handleFolderChange}
        onItemIdChange={handleItemIdChange}
        onTagInputChange={onTagInputChange}
        onAddTag={onAddTag}
        onRemoveTag={onRemoveTag}
        onOpenItem={onOpenItem}
        onOpenReader={onOpenReader}
      />

      {viewMode !== 'preview' ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/50 bg-secondary/20 px-6 py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Encabezado 1"
            onClick={() => onInsertText('# ')}
          >
            <Heading1 className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Encabezado 2"
            onClick={() => onInsertText('## ')}
          >
            <Heading2 className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Negrita"
            onClick={() => onInsertText('texto', { before: '**', after: '**' })}
          >
            <Bold className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Cursiva"
            onClick={() => onInsertText('texto', { before: '*', after: '*' })}
          >
            <Italic className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Cita"
            onClick={() => onInsertText('> ')}
          >
            <Quote className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Lista"
            onClick={() => onInsertText('- ')}
          >
            <List className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Checklist"
            onClick={() => onInsertText('- [ ] ')}
          >
            <CheckSquare className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Bloque de código"
            onClick={() =>
              onInsertText('código', { before: '\n```\n', after: '\n```\n' })
            }
          >
            <Code className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title="Insertar enlace interno [[Wikilink]]"
            onClick={() =>
              onInsertText('Nombre de nota', { before: '[[', after: ']]' })
            }
            className="gap-1 px-2 font-mono text-[11px] text-muted-foreground hover:text-foreground"
          >
            <Link2 className="size-3" />
            <span>[[Wikilink]]</span>
          </Button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-hidden">
        <div
          className={cn(
            'h-full',
            viewMode === 'split' &&
              'grid grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0',
          )}
        >
          {viewMode !== 'preview' ? (
            <div className="relative h-full w-full">
              <textarea
                ref={textareaRef}
                value={draft.content}
                onFocus={(e) => {
                  setIsTextareaFocused(true);
                  syncSelection(e.currentTarget);
                }}
                onBlur={() => {
                  setIsTextareaFocused(false);
                }}
                onChange={(e) => {
                  onPatchDraft({ content: e.target.value });
                  syncSelection(e.currentTarget);
                }}
                onClick={(e) => syncSelection(e.currentTarget)}
                onSelect={(e) => syncSelection(e.currentTarget)}
                onKeyDown={(e) => {
                  if (isWikilinkMenuOpen) {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      if (activeWikilinkQuery) {
                        setDismissedTrigger({
                          start: activeWikilinkQuery.start,
                          query: activeWikilinkQuery.query,
                        });
                      }
                      return;
                    }
                    if (wikilinkSuggestions.length > 0) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setActiveSuggestionIndex(
                          (prev) => (prev + 1) % wikilinkSuggestions.length,
                        );
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setActiveSuggestionIndex(
                          (prev) =>
                            (prev - 1 + wikilinkSuggestions.length) %
                            wikilinkSuggestions.length,
                        );
                        return;
                      }
                      if (e.key === 'Enter' || e.key === 'Tab') {
                        e.preventDefault();
                        const chosen = wikilinkSuggestions[clampedActiveIndex];
                        if (chosen) {
                          handleSelectWikilinkSuggestion(chosen);
                        }
                        return;
                      }
                    }
                  }

                  if (e.key === 'Tab') {
                    e.preventDefault();
                    onInsertText('  ');
                  }
                }}
                onKeyUp={(e) => {
                  if (
                    e.key === 'ArrowDown' ||
                    e.key === 'ArrowUp' ||
                    e.key === 'Enter' ||
                    e.key === 'Escape' ||
                    e.key === 'Tab'
                  ) {
                    return;
                  }
                  syncSelection(e.currentTarget);
                }}
                placeholder="Escribe tus notas en Markdown... Usa [[Nombre de nota]] para enlazar notas o - [ ] para checklists."
                aria-label="Contenido Markdown de la nota"
                className="scrollbar-subtle h-full w-full resize-none bg-background px-6 py-5 font-mono text-[13px] leading-relaxed text-foreground placeholder:text-muted-foreground/50 outline-none"
              />
              {isWikilinkMenuOpen && activeWikilinkQuery ? (
                <NoteWikilinkMenu
                  id={menuId}
                  query={activeWikilinkQuery.query}
                  suggestions={wikilinkSuggestions}
                  activeIndex={clampedActiveIndex}
                  position={menuPosition}
                  onActiveIndexChange={setActiveSuggestionIndex}
                  onSelect={handleSelectWikilinkSuggestion}
                />
              ) : null}
            </div>
          ) : null}

          {viewMode !== 'edit' ? (
            <div className="scrollbar-subtle h-full overflow-y-auto px-6 py-5">
              <div className="mx-auto max-w-3xl">
                {deferredPreviewContent.trim() ? (
                  <MarkdownPreview
                    content={deferredPreviewContent}
                    variant="document"
                    existingNoteTitles={existingTitles}
                    onWikilinkClick={onWikilinkClick}
                    onToggleChecklist={onToggleChecklist}
                  />
                ) : (
                  <p className="text-xs italic text-muted-foreground">
                    Esta nota aún no tiene contenido. Empieza a escribir en
                    Markdown para ver la vista previa.
                  </p>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <NoteBacklinksBar
        noteId={noteId}
        noteTitle={backlinkTitle ?? draft.title}
        onSelectNote={onSelectNote}
      />
    </>
  );
});
