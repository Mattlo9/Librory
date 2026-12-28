import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act, createElement, createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { mergeItemNotesAndBacklinks } from '@/features/notes/lib/itemNotes';
import {
  buildCompiledHighlightsNoteInput,
  COMPILED_HIGHLIGHTS_FOLDER,
  COMPILED_HIGHLIGHTS_TAG,
  compileHighlightsNoteMarkdown,
  sortHighlightsForNote,
} from '@/features/notes/lib/compileHighlightsNote';
import {
  buildCreateNoteInputFromTemplate,
  getNoteTemplateById,
  NOTE_TEMPLATES,
} from '@/features/notes/lib/noteTemplates';
import { formatHighlightAsMarkdown } from '@/features/notes/lib/obsidianExport';
import {
  applyWikilinkSuggestion,
  detectActiveWikilinkQuery,
  filterWikilinkSuggestions,
} from '@/features/notes/lib/wikilinkAutocomplete';
import { useNavigationStore } from '@/store/navigationStore';
import type { Highlight, NoteBacklink, NoteWithItem, PomodoroBookOption } from '@/types/domain';

function makeHighlight(overrides: Partial<Highlight> = {}): Highlight {
  return {
    id: overrides.id ?? 'h-1',
    item_id: overrides.item_id ?? 'book-1',
    quote_text: overrides.quote_text ?? 'Cita de prueba',
    note_markdown: overrides.note_markdown ?? '',
    page_number: overrides.page_number === undefined ? 10 : overrides.page_number,
    location_cfi: overrides.location_cfi ?? null,
    color: overrides.color ?? 'amber',
    created_at: overrides.created_at ?? '2026-12-01T10:00:00Z',
    updated_at: overrides.updated_at ?? '2026-12-01T10:00:00Z',
  };
}

function withHappyDom(fn: (win: Window) => Promise<void> | void) {
  return async () => {
    const win = new Window();
    const g = globalThis as unknown as Record<string, unknown>;
    const keys = [
      'window',
      'document',
      'HTMLElement',
      'HTMLTextAreaElement',
      'Element',
      'SVGElement',
      'Node',
      'NodeFilter',
      'Event',
      'InputEvent',
      'CustomEvent',
      'MouseEvent',
      'KeyboardEvent',
      'FocusEvent',
      'DocumentFragment',
      'MutationObserver',
      'getComputedStyle',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'IS_REACT_ACT_ENVIRONMENT',
    ] as const;
    const prev = new Map<string, PropertyDescriptor | undefined>();
    for (const k of keys) {
      prev.set(k, Object.getOwnPropertyDescriptor(g, k));
    }

    try {
      g.window = win;
      g.document = win.document;
      g.HTMLElement = win.HTMLElement;
      g.HTMLTextAreaElement = win.HTMLTextAreaElement;
      g.Element = win.Element;
      g.SVGElement = win.SVGElement;
      g.Node = win.Node;
      g.NodeFilter = win.NodeFilter;
      g.Event = win.Event;
      g.InputEvent = win.InputEvent;
      g.CustomEvent = win.CustomEvent;
      g.MouseEvent = win.MouseEvent;
      g.KeyboardEvent = win.KeyboardEvent;
      g.FocusEvent = win.FocusEvent;
      g.DocumentFragment = win.DocumentFragment;
      g.MutationObserver = win.MutationObserver;
      g.getComputedStyle = win.getComputedStyle.bind(win);
      g.requestAnimationFrame = win.requestAnimationFrame.bind(win);
      g.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
      g.IS_REACT_ACT_ENVIRONMENT = true;
      await fn(win);
    } finally {
      win.close();
      for (const k of keys) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(g, k, desc);
        else delete g[k];
      }
    }
  };
}

describe('wikilinkAutocomplete helpers', () => {
  test('detectActiveWikilinkQuery detects open [[ triggers and rejects invalid spans', () => {
    expect(detectActiveWikilinkQuery('[[', 2)).toEqual({
      start: 0,
      end: 2,
      query: '',
    });
    expect(detectActiveWikilinkQuery('Ver [[Sist', 10)).toEqual({
      start: 4,
      end: 10,
      query: 'Sist',
    });
    expect(detectActiveWikilinkQuery('[[Uno]] y [[Dos', 15)).toEqual({
      start: 10,
      end: 15,
      query: 'Dos',
    });
    expect(detectActiveWikilinkQuery('[[[Nota', 7)).toEqual({
      start: 1,
      end: 7,
      query: 'Nota',
    });

    // Rejected cases
    expect(detectActiveWikilinkQuery('Texto normal', 12)).toBeNull();
    expect(detectActiveWikilinkQuery('[', 1)).toBeNull();
    expect(detectActiveWikilinkQuery('[[Cerrado]]', 11)).toBeNull();
    expect(detectActiveWikilinkQuery('[[Cerrado]] hola', 16)).toBeNull();
    expect(detectActiveWikilinkQuery('[[Salto\nlinea', 13)).toBeNull();
    expect(detectActiveWikilinkQuery('[[Salto\rlinea', 13)).toBeNull();
    expect(detectActiveWikilinkQuery('Ver [[Nota', 4, 10)).toBeNull();
  });

  test('filterWikilinkSuggestions mixes notes and books, ranks matches, normalizes accents, and excludes current note', () => {
    const notes = [
      { id: 'n-self', title: 'Sistemas actuales', folder: 'Trabajo' },
      { id: 'n-1', title: 'Arquitectura limpia', folder: 'Ingeniería' },
      { id: 'n-2', title: 'Introducción a la filosofía', folder: '' },
      { id: 'n-3', title: 'Microarquitectura moderna', folder: 'Hardware' },
    ];
    const books: PomodoroBookOption[] = [
      {
        id: 'b-1',
        title: 'Arquitectura de software',
        author: 'Robert Martin',
        status: 'reading',
      },
      {
        id: 'b-2',
        title: 'Diseño orientado al dominio',
        author: 'Eric Evans',
        status: 'to_read',
      },
    ];

    const filtered = filterWikilinkSuggestions({
      query: 'arqui',
      notes,
      books,
      excludeNoteId: 'n-self',
    });

    expect(filtered.map((s) => `${s.kind}:${s.title}`)).toEqual([
      'note:Arquitectura limpia',
      'book:Arquitectura de software',
      'note:Microarquitectura moderna',
    ]);

    const accented = filterWikilinkSuggestions({
      query: 'filosofia',
      notes,
      books,
    });
    expect(accented.map((s) => s.id)).toEqual(['n-2']);

    const limited = filterWikilinkSuggestions({
      query: '',
      notes,
      books,
      excludeNoteId: 'n-self',
      limit: 2,
    });
    expect(limited.length).toBe(2);
    expect(limited.every((s) => s.id !== 'n-self')).toBe(true);
  });

  test('applyWikilinkSuggestion replaces open fragment cleanly and sanitizes brackets/newlines', () => {
    const source = 'Comparar con [[arq ahora mismo';
    const trigger = detectActiveWikilinkQuery(source, 18);
    expect(trigger).not.toBeNull();

    const applied = applyWikilinkSuggestion(source, trigger!, 'Arquitectura [v2]\nFinal');
    expect(applied.content).toBe('Comparar con [[Arquitectura v2 Final]] ahora mismo');
    expect(applied.cursorPosition).toBe('Comparar con [[Arquitectura v2 Final]]'.length);

    // Editing inside an existing `[[...]]` pair must consume the trailing `]]` instead of creating `]]]]`.
    const inside = 'Ver [[Sist]] aquí';
    const insideTrigger = detectActiveWikilinkQuery(inside, 10);
    expect(insideTrigger).not.toBeNull();
    const insideApplied = applyWikilinkSuggestion(inside, insideTrigger!, 'Sistemas');
    expect(insideApplied.content).toBe('Ver [[Sistemas]] aquí');
    expect(insideApplied.cursorPosition).toBe('Ver [[Sistemas]]'.length);
  });
});

describe('compileHighlightsNote helpers', () => {
  test('sortHighlightsForNote orders by page ascending, puts null/zero pages last, and tie-breaks by created_at', () => {
    const hPage12 = makeHighlight({
      id: 'h-12',
      page_number: 12,
      created_at: '2026-12-01T10:00:00Z',
    });
    const hPage3Late = makeHighlight({
      id: 'h-3b',
      page_number: 3,
      created_at: '2026-12-01T12:00:00Z',
    });
    const hPage3Early = makeHighlight({
      id: 'h-3a',
      page_number: 3,
      created_at: '2026-12-01T08:00:00Z',
    });
    const hNoPageLate = makeHighlight({
      id: 'h-null-b',
      page_number: null,
      created_at: '2026-12-02T09:00:00Z',
    });
    const hZeroPageEarly = makeHighlight({
      id: 'h-zero-a',
      page_number: 0,
      created_at: '2026-12-01T07:00:00Z',
    });

    const input = [hNoPageLate, hPage12, hPage3Late, hZeroPageEarly, hPage3Early];
    const sorted = sortHighlightsForNote(input);

    expect(sorted.map((h) => h.id)).toEqual(['h-3a', 'h-3b', 'h-12', 'h-zero-a', 'h-null-b']);
    // Must not mutate input array
    expect(input.map((h) => h.id)).toEqual(['h-null-b', 'h-12', 'h-3b', 'h-zero-a', 'h-3a']);
  });

  test('compileHighlightsNoteMarkdown renders heading, author, summary, and formatHighlightAsMarkdown blocks', () => {
    const hFirst = makeHighlight({
      id: 'h-1',
      page_number: 5,
      quote_text: 'La simplicidad es un prerrequisito para la fiabilidad.',
      note_markdown: 'Clave para arquitectura.',
      created_at: '2026-12-01T09:00:00Z',
    });
    const hSecond = makeHighlight({
      id: 'h-2',
      page_number: null,
      quote_text: 'Nota general sin página.',
      note_markdown: '',
      created_at: '2026-12-01T10:00:00Z',
    });

    const markdown = compileHighlightsNoteMarkdown({
      title: 'Diseño de Sistemas',
      author: 'Edsger Dijkstra',
      highlights: [hSecond, hFirst],
    });

    expect(markdown).toContain('# Diseño de Sistemas');
    expect(markdown).toContain('**Autor:** Edsger Dijkstra');
    expect(markdown).toContain('2 subrayados compilados · 1 con nota propia');

    const firstBlock = formatHighlightAsMarkdown(hFirst);
    const secondBlock = formatHighlightAsMarkdown(hSecond);
    expect(markdown.indexOf(firstBlock) > -1).toBe(true);
    expect(markdown.indexOf(secondBlock) > markdown.indexOf(firstBlock)).toBe(true);

    const emptyMd = compileHighlightsNoteMarkdown({
      title: '   ',
      highlights: [],
    });
    expect(emptyMd).toContain('# Libro sin título');
    expect(emptyMd).toContain('0 subrayados compilados');
    expect(emptyMd).toContain('aún no tiene subrayados guardados');
  });

  test('buildCompiledHighlightsNoteInput sets required title, folder, tag, and item_id', () => {
    const input = buildCompiledHighlightsNoteInput({
      itemId: 'item-42',
      title: 'Deep Work',
      author: 'Cal Newport',
      highlights: [makeHighlight({ page_number: 22, quote_text: 'Enfoque profundo.' })],
    });

    expect(input.item_id).toBe('item-42');
    expect(input.title).toBe('Subrayados — Deep Work');
    expect(input.folder).toBe(COMPILED_HIGHLIGHTS_FOLDER);
    expect(input.tags).toEqual([COMPILED_HIGHLIGHTS_TAG]);
    expect(input.content).toContain('# Deep Work');
  });
});

describe('noteTemplates helpers', () => {
  test('defines all 5 required Spanish templates and builds CreateNoteInput properly', () => {
    expect(NOTE_TEMPLATES.map((t) => t.name)).toEqual([
      'Nota en blanco',
      'Resumen de libro',
      'Ficha de paper académico',
      'Método Cornell',
      'Concepto técnico (Zettel)',
    ]);
    expect(new Set(NOTE_TEMPLATES.map((t) => t.id)).size).toBe(5);

    const cornell = buildCreateNoteInputFromTemplate('cornell', {
      itemId: 'book-9',
    });
    expect(cornell.title).toBe('Cornell — ');
    expect(cornell.folder).toBe('Estudio');
    expect(cornell.tags).toEqual(['cornell', 'estudio']);
    expect(cornell.item_id).toBe('book-9');
    expect(cornell.content).toContain('Método Cornell');

    const overridden = buildCreateNoteInputFromTemplate('book-summary', {
      folder: 'Filosofía',
      title: 'Resumen — Meditaciones',
    });
    expect(overridden.folder).toBe('Filosofía');
    expect(overridden.title).toBe('Resumen — Meditaciones');

    const blankOverride = buildCreateNoteInputFromTemplate('academic-paper', {
      folder: '',
    });
    expect(blankOverride.folder).toBe('');

    expect(getNoteTemplateById('technical-zettel').defaultFolder).toBe('Zettelkasten');
  });
});

describe('InspectorNotesSection deduplication', () => {
  test('mergeItemNotesAndBacklinks deduplicates linked notes and [[title]] mentions', () => {
    const linked: NoteWithItem[] = [
      {
        id: 'n-1',
        title: 'Nota vinculada y mencionada',
        content: '[[Clean Code]]',
        folder: 'Lecturas',
        item_id: 'b-1',
        is_pinned: 0,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
        tags: [],
        item_title: 'Clean Code',
        item_author: 'Robert Martin',
      },
      {
        id: 'n-2',
        title: 'Nota solo vinculada',
        content: 'Sin wikilink explícito',
        folder: '',
        item_id: 'b-1',
        is_pinned: 0,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
        tags: [],
        item_title: 'Clean Code',
        item_author: 'Robert Martin',
      },
    ];
    const backlinks: NoteBacklink[] = [
      { id: 'n-1', title: 'Nota vinculada y mencionada' },
      { id: 'n-3', title: 'Nota solo mención' },
    ];

    const merged = mergeItemNotesAndBacklinks(linked, backlinks);
    expect(merged).toEqual([
      {
        id: 'n-1',
        title: 'Nota vinculada y mencionada',
        folder: 'Lecturas',
        source: 'both',
      },
      {
        id: 'n-2',
        title: 'Nota solo vinculada',
        folder: null,
        source: 'linked',
      },
      {
        id: 'n-3',
        title: 'Nota solo mención',
        folder: null,
        source: 'mention',
      },
    ]);
  });
});

describe('navigationStore openNote', () => {
  test('navigates to notes, sets pendingNoteId, clears overlays, and clears pendingNoteId cleanly', () => {
    const prev = useNavigationStore.getState();
    const snapshot = {
      activeSection: prev.activeSection,
      history: [...prev.history],
      historyIndex: prev.historyIndex,
      activeTypeFilter: prev.activeTypeFilter,
      activeStatusFilter: prev.activeStatusFilter,
      commandPaletteOpen: prev.commandPaletteOpen,
      selectedItemId: prev.selectedItemId,
      readerTarget: prev.readerTarget,
      pendingNoteId: prev.pendingNoteId,
      contentSearchQuery: prev.contentSearchQuery,
      contentSearchItemId: prev.contentSearchItemId,
    };

    try {
      useNavigationStore.setState({
        activeSection: 'highlights',
        history: ['all', 'highlights'],
        historyIndex: 1,
        selectedItemId: 'item-123',
        readerTarget: { itemId: 'item-123', page: 5 },
        commandPaletteOpen: true,
        pendingNoteId: null,
      });

      useNavigationStore.getState().openNote('note-abc');
      const afterOpen = useNavigationStore.getState();
      expect(afterOpen.activeSection).toBe('notes');
      expect(afterOpen.pendingNoteId).toBe('note-abc');
      expect(afterOpen.selectedItemId).toBeNull();
      expect(afterOpen.readerTarget).toBeNull();
      expect(afterOpen.commandPaletteOpen).toBe(false);

      // Re-opening another note while already on notes still clears inspector/reader
      useNavigationStore.setState({
        selectedItemId: 'item-999',
        readerTarget: { itemId: 'item-999' },
      });
      useNavigationStore.getState().openNote('note-xyz');
      const afterSecond = useNavigationStore.getState();
      expect(afterSecond.activeSection).toBe('notes');
      expect(afterSecond.pendingNoteId).toBe('note-xyz');
      expect(afterSecond.selectedItemId).toBeNull();
      expect(afterSecond.readerTarget).toBeNull();

      useNavigationStore.getState().clearPendingNoteId();
      expect(useNavigationStore.getState().pendingNoteId).toBeNull();
    } finally {
      useNavigationStore.setState(snapshot);
    }
  });
});

describe('NoteEditorPane wikilink autocomplete UI', () => {
  test(
    'opens suggestions on [[, navigates with ArrowDown, inserts with Enter, and dismisses with Escape',
    withHappyDom(async (win) => {
      const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
      const { NoteEditorPane } = await import('@/features/notes/components/NoteEditorPane');

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const container = win.document.createElement('div');
      win.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);

      function Harness() {
        const [content, setContent] = useState('');
        const titleRef = createRef<HTMLInputElement | null>();
        const textareaRef = createRef<HTMLTextAreaElement | null>();
        return createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(NoteEditorPane, {
            noteId: 'note-current',
            isPinned: false,
            draft: {
              id: 'note-current',
              title: 'Actual',
              content,
              folder: '',
              tags: [],
              itemId: null,
            },
            deferredPreviewContent: content,
            viewMode: 'edit',
            saveStatus: 'saved',
            tagInput: '',
            uniqueFolders: [],
            noteOptions: [
              { id: 'note-current', title: 'Actual', folder: '' },
              { id: 'note-1', title: 'Zettelkasten', folder: 'PKM' },
            ],
            bookOptions: [
              {
                id: 'book-1',
                title: 'Zero to One',
                author: 'Peter Thiel',
                status: 'reading',
              },
            ],
            existingTitles: new Set(['actual', 'zettelkasten']),
            titleInputRef: titleRef,
            textareaRef,
            onViewModeChange: () => {},
            onRetrySave: () => {},
            onTogglePin: () => {},
            onExportSingle: () => {},
            onCopyMarkdown: () => {},
            onExportVault: () => {},
            onRequestDelete: () => {},
            onPatchDraft: (patch) => {
              if (patch.content !== undefined) setContent(patch.content);
            },
            onTagInputChange: () => {},
            onAddTag: () => {},
            onRemoveTag: () => {},
            onInsertText: () => {},
            onWikilinkClick: () => {},
            onToggleChecklist: () => {},
            onOpenItem: () => {},
            onOpenReader: () => {},
            onSelectNote: () => {},
          }),
        );
      }

      try {
        await act(async () => {
          root.render(createElement(Harness));
        });

        const textarea = container.querySelector('textarea');
        expect(textarea).not.toBeNull();

        const setTextareaValue = (value: string, cursor: number) => {
          const el = textarea!;
          const proto = win.HTMLTextAreaElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          desc?.set?.call(el, value);
          el.setSelectionRange(cursor, cursor);
          el.dispatchEvent(new win.Event('input', { bubbles: true }));

          // When another test file pre-imported react-dom before happy-dom existed,
          // React caches isInputEventSupported=false and skips native input events for onChange.
          const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
          if (propsKey) {
            const props = (
              el as unknown as Record<
                string,
                {
                  onChange?: (event: {
                    target: HTMLTextAreaElement;
                    currentTarget: HTMLTextAreaElement;
                  }) => void;
                }
              >
            )[propsKey];
            const targetEl = el as unknown as HTMLTextAreaElement;
            props?.onChange?.({
              target: targetEl,
              currentTarget: targetEl,
            });
          }
        };

        await act(async () => {
          textarea!.focus();
          setTextareaValue('Ver [[Z', 7);
        });

        const listbox = container.querySelector('[role="listbox"]');
        expect(listbox).not.toBeNull();
        const options = Array.from(container.querySelectorAll('[role="option"]'));
        expect(options.length).toBe(2);
        expect(options[0]?.textContent).toContain('Zettelkasten');
        expect(options[1]?.textContent).toContain('Zero to One');

        // Navigate to second item and confirm with Enter
        await act(async () => {
          textarea!.dispatchEvent(
            new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
          );
        });
        expect(options[1]?.getAttribute('aria-selected')).toBe('true');

        await act(async () => {
          textarea!.dispatchEvent(
            new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        });
        expect(textarea!.value).toBe('Ver [[Zero to One]]');
        expect(container.querySelector('[role="listbox"]')).toBeNull();

        // Trigger again and dismiss with Escape
        await act(async () => {
          setTextareaValue('Ver [[Zero to One]] y [[Z', 25);
        });
        expect(container.querySelector('[role="listbox"]')).not.toBeNull();
        await act(async () => {
          textarea!.dispatchEvent(
            new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          );
        });
        expect(container.querySelector('[role="listbox"]')).toBeNull();
      } finally {
        await act(async () => {
          root.unmount();
        });
        queryClient.clear();
      }
    }),
  );
});
