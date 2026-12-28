import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, FileText, Maximize2, NotebookPen, Plus, Search } from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import {
  NoteEditorPane,
  type NoteDraft,
  type NoteEditorViewMode,
} from '@/features/notes/components/NoteEditorPane';
import { useNoteAutosave } from '@/features/notes/hooks/useNoteAutosave';
import {
  toNoteMeta,
  useCreateNote,
  useDeleteNote,
  useNoteDetail,
  useNotesMetaList,
  useUpdateNote,
} from '@/features/notes/hooks/useNotes';
import {
  buildCreateNoteInputFromTemplate,
  NOTE_TEMPLATES,
  type NoteTemplateId,
} from '@/features/notes/lib/noteTemplates';
import {
  buildObsidianMarkdown,
  exportNotesVaultToFolder,
  exportSingleNoteToFile,
} from '@/features/notes/lib/obsidianExport';
import { usePomodoroBookOptions } from '@/features/stats/hooks/useStudyStats';
import { normalizeForSearch } from '@/lib/text';
import { queryKeys } from '@/query/keys';
import { normalizeNoteTags } from '@/services/noteRepository';
import { useNavigationStore } from '@/store/navigationStore';
import { useReaderWorkspaceStore } from '@/store/readerWorkspaceStore';
import type {
  NoteMetaWithItem,
  NoteWithItem,
  PomodoroBookOption,
  UpdateNoteInput,
} from '@/types/domain';

interface ReaderSplitNotePaneProps {
  noteId: string | null;
  primaryItemId: string | null;
  primaryItemTitle: string | null;
  onSelectNoteId: (noteId: string | null) => void;
  onOpenBookInPrimary: (itemId: string) => void;
  onOpenItemInInspector: (itemId: string) => void;
}

const FOLDER_COLLATOR = new Intl.Collator('es');
const CHECKLIST_LINE_RE = /^(\s*[-*]\s+\[)[ xX](\])/;
const EMPTY_NOTES_META: NoteMetaWithItem[] = [];
const EMPTY_BOOK_OPTIONS: PomodoroBookOption[] = [];

function appendQuoteBlock(existing: string, snippet: string): string {
  if (!existing.trim()) return snippet;
  const prefix = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  return `${existing}${prefix}${snippet}`;
}

/**
 * Full Markdown long-form note editor rendered inside the reader's secondary split pane.
 * Reuses `NoteEditorPane` (toolbar, split/preview, wikilinks, backlinks, frontmatter,
 * highlight insertion) and allows opening/searching any note in the vault.
 */
export function ReaderSplitNotePane({
  noteId,
  primaryItemId,
  primaryItemTitle,
  onSelectNoteId,
  onOpenBookInPrimary,
  onOpenItemInInspector,
}: ReaderSplitNotePaneProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [bookOptionsEnabled, setBookOptionsEnabled] = useState(false);
  const [viewMode, setViewMode] = useState<NoteEditorViewMode>('edit');
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [notePendingDelete, setNotePendingDelete] = useState<NoteMetaWithItem | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const queryClient = useQueryClient();
  const notesMetaQuery = useNotesMetaList(true);
  const bookOptionsQuery = usePomodoroBookOptions(pickerOpen || bookOptionsEnabled);
  const createNoteMutation = useCreateNote();
  const updateNoteMutation = useUpdateNote();
  const deleteNoteMutation = useDeleteNote();

  const pendingSplitNoteQuote = useReaderWorkspaceStore((s) => s.pendingSplitNoteQuote);
  const consumeSplitNoteQuote = useReaderWorkspaceStore((s) => s.consumeSplitNoteQuote);

  const noteDetailQuery = useNoteDetail(noteId);
  const selectedNote = noteDetailQuery.data ?? null;

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const draftRef = useRef<NoteDraft | null>(null);
  const selectedNoteIdRef = useRef<string | null>(noteId);
  const selectedNoteRef = useRef<NoteWithItem | null>(selectedNote);
  const bookOptionsRef = useRef<PomodoroBookOption[]>(bookOptionsQuery.data ?? EMPTY_BOOK_OPTIONS);
  const updateMutateAsyncRef = useRef(updateNoteMutation.mutateAsync);
  const createMutateAsyncRef = useRef(createNoteMutation.mutateAsync);
  const lastConsumedQuoteIdRef = useRef<number | null>(null);
  const autoSelectedForItemRef = useRef<string | null>(null);

  const allNotes = notesMetaQuery.data ?? EMPTY_NOTES_META;
  const bookOptions = useMemo<PomodoroBookOption[]>(() => {
    if (bookOptionsQuery.data) return bookOptionsQuery.data;
    if (selectedNote?.item_id) {
      return [
        {
          id: selectedNote.item_id,
          title: selectedNote.item_title ?? 'Libro vinculado',
          author: selectedNote.item_author ?? '',
          status: 'reading',
        },
      ];
    }
    return EMPTY_BOOK_OPTIONS;
  }, [
    bookOptionsQuery.data,
    selectedNote?.item_author,
    selectedNote?.item_id,
    selectedNote?.item_title,
  ]);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    selectedNoteIdRef.current = noteId;
  }, [noteId]);
  useEffect(() => {
    selectedNoteRef.current = selectedNote;
  }, [selectedNote]);
  useEffect(() => {
    bookOptionsRef.current = bookOptions;
  }, [bookOptions]);
  useEffect(() => {
    updateMutateAsyncRef.current = updateNoteMutation.mutateAsync;
  }, [updateNoteMutation.mutateAsync]);
  useEffect(() => {
    createMutateAsyncRef.current = createNoteMutation.mutateAsync;
  }, [createNoteMutation.mutateAsync]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const showFeedback = useCallback((message: string) => {
    setFeedbackMessage(message);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedbackMessage(null);
      feedbackTimerRef.current = null;
    }, 2600);
  }, []);

  const showFeedbackRef = useRef(showFeedback);
  useEffect(() => {
    showFeedbackRef.current = showFeedback;
  }, [showFeedback]);

  const applyOptimisticCachePatch = useCallback(
    (targetId: string, patch: UpdateNoteInput) => {
      const updatedAt = new Date().toISOString();
      const applyPatchToMeta = (meta: NoteMetaWithItem): NoteMetaWithItem => {
        const nextItemId = patch.item_id !== undefined ? patch.item_id : meta.item_id;
        const matchedBook =
          patch.item_id !== undefined && nextItemId
            ? bookOptionsRef.current.find((b) => b.id === nextItemId)
            : null;
        return {
          ...meta,
          ...(patch.title !== undefined ? { title: patch.title.trim() || 'Nota sin título' } : {}),
          ...(patch.content !== undefined ? { snippet: patch.content.slice(0, 180) } : {}),
          ...(patch.folder !== undefined ? { folder: patch.folder.trim() } : {}),
          ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
          item_id: nextItemId,
          item_title:
            patch.item_id === undefined
              ? meta.item_title
              : nextItemId === meta.item_id
                ? meta.item_title
                : (matchedBook?.title ?? null),
          item_author:
            patch.item_id === undefined
              ? meta.item_author
              : nextItemId === meta.item_id
                ? meta.item_author
                : (matchedBook?.author ?? null),
          updated_at: updatedAt,
        };
      };

      queryClient.setQueryData<NoteMetaWithItem[]>(queryKeys.notesMeta, (prev) =>
        prev?.map((entry) => (entry.id === targetId ? applyPatchToMeta(entry) : entry)),
      );
      queryClient.setQueryData<NoteWithItem | null>(queryKeys.noteDetail(targetId), (prev) => {
        if (!prev) return prev;
        const nextMeta = applyPatchToMeta(toNoteMeta(prev));
        return {
          ...prev,
          ...nextMeta,
          ...(patch.content !== undefined ? { content: patch.content } : {}),
        };
      });
    },
    [queryClient],
  );

  const {
    saveStatus,
    setSaveStatus,
    scheduleSave,
    flushAll: flushPendingSave,
    discardAndWait,
    getPendingPatch,
    getNoteStatus,
  } = useNoteAutosave({
    persist: (targetId, patch) => updateMutateAsyncRef.current({ id: targetId, patch }),
    onOptimisticPatch: applyOptimisticCachePatch,
    onError: (_targetId, error) => {
      console.error('Error guardando nota en vista dividida:', error);
      showFeedbackRef.current('No se pudo guardar la nota. Pulsa Reintentar.');
    },
  });

  // Auto-select the most recent note linked to the active book when no note is chosen yet.
  useEffect(() => {
    if (notesMetaQuery.isLoading || noteId !== null || !primaryItemId) return;
    if (autoSelectedForItemRef.current === primaryItemId) return;
    const linked = allNotes.find((n) => n.item_id === primaryItemId);
    if (linked) {
      autoSelectedForItemRef.current = primaryItemId;
      onSelectNoteId(linked.id);
    }
  }, [allNotes, noteId, notesMetaQuery.isLoading, onSelectNoteId, primaryItemId]);

  // Clear selection if a previously selected note no longer exists after reload.
  useEffect(() => {
    if (noteDetailQuery.isLoading || notesMetaQuery.isLoading || !noteId) return;
    if (noteDetailQuery.data === null && !allNotes.some((n) => n.id === noteId)) {
      onSelectNoteId(null);
    }
  }, [
    allNotes,
    noteDetailQuery.data,
    noteDetailQuery.isLoading,
    noteId,
    notesMetaQuery.isLoading,
    onSelectNoteId,
  ]);

  // Sync draft when switching to another note.
  useEffect(() => {
    if (!selectedNote || selectedNote.id !== noteId) {
      if (noteId === null) {
        draftRef.current = null;
        setDraft(null);
      }
      return;
    }
    if (draftRef.current && draftRef.current.id === selectedNote.id) {
      const noteIsClean =
        getNoteStatus(selectedNote.id) === 'saved' && !getPendingPatch(selectedNote.id);
      if (
        noteIsClean &&
        (draftRef.current.title !== selectedNote.title ||
          draftRef.current.content !== selectedNote.content ||
          draftRef.current.folder !== selectedNote.folder ||
          draftRef.current.itemId !== selectedNote.item_id)
      ) {
        const reconciled: NoteDraft = {
          id: selectedNote.id,
          title: selectedNote.title,
          content: selectedNote.content,
          folder: selectedNote.folder,
          tags: selectedNote.tags,
          itemId: selectedNote.item_id,
        };
        draftRef.current = reconciled;
        setDraft(reconciled);
      }
      return;
    }
    const pendingPatch = getPendingPatch(selectedNote.id);
    const nextDraft: NoteDraft = {
      id: selectedNote.id,
      title: pendingPatch?.title ?? selectedNote.title,
      content: pendingPatch?.content ?? selectedNote.content,
      folder: pendingPatch?.folder ?? selectedNote.folder,
      tags: pendingPatch?.tags ?? selectedNote.tags,
      itemId: pendingPatch?.item_id !== undefined ? pendingPatch.item_id : selectedNote.item_id,
    };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    setTagInput('');
    setSaveStatus(getNoteStatus(selectedNote.id));
  }, [selectedNote, noteId, getPendingPatch, getNoteStatus, setSaveStatus]);

  const draftContent = draft?.content ?? '';
  const deferredPreviewContent = useDeferredValue(draftContent);

  const uniqueFolders = useMemo(() => {
    const set = new Set<string>();
    for (const note of allNotes) {
      const f = note.folder.trim();
      if (f) set.add(f);
    }
    return Array.from(set).toSorted(FOLDER_COLLATOR.compare);
  }, [allNotes]);

  const titleLookup = useMemo(() => {
    const map = new Map<string, NoteMetaWithItem>();
    const bookMap = new Map<string, PomodoroBookOption>();
    const titles = new Set<string>();
    for (const note of allNotes) {
      const key = note.title.trim().toLowerCase();
      if (key) {
        titles.add(key);
        if (!map.has(key)) map.set(key, note);
      }
    }
    for (const book of bookOptions) {
      const key = book.title.trim().toLowerCase();
      if (key) {
        titles.add(key);
        if (!bookMap.has(key)) bookMap.set(key, book);
      }
    }
    return { map, bookMap, titles };
  }, [allNotes, bookOptions]);

  const { bookLinkedNotes, otherVaultNotes } = useMemo(() => {
    if (!pickerOpen) {
      return {
        bookLinkedNotes: EMPTY_NOTES_META,
        otherVaultNotes: EMPTY_NOTES_META,
      };
    }
    const q = normalizeForSearch(pickerQuery);
    const linked: NoteMetaWithItem[] = [];
    const others: NoteMetaWithItem[] = [];
    for (const note of allNotes) {
      if (q) {
        const hay = normalizeForSearch(
          `${note.title} ${note.folder} ${note.item_title ?? ''} ${note.snippet}`,
        );
        if (!hay.includes(q)) continue;
      }
      if (primaryItemId && note.item_id === primaryItemId) {
        linked.push(note);
      } else {
        others.push(note);
      }
    }
    return { bookLinkedNotes: linked, otherVaultNotes: others };
  }, [allNotes, pickerOpen, pickerQuery, primaryItemId]);

  const scheduleDraftPatch = useCallback(
    (patch: Partial<Omit<NoteDraft, 'id'>>) => {
      const current = draftRef.current;
      if (!current) return;
      const next: NoteDraft = { ...current, ...patch };
      draftRef.current = next;
      setDraft(next);
      const repoPatch: UpdateNoteInput = {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.folder !== undefined ? { folder: patch.folder } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        ...(patch.itemId !== undefined ? { item_id: patch.itemId } : {}),
      };
      scheduleSave(current.id, repoPatch);
    },
    [scheduleSave],
  );

  const selectNote = useCallback(
    (nextId: string) => {
      if (nextId === selectedNoteIdRef.current) {
        setPickerOpen(false);
        return;
      }
      void flushPendingSave();
      draftRef.current = null;
      setDraft(null);
      setPickerOpen(false);
      onSelectNoteId(nextId);
    },
    [flushPendingSave, onSelectNoteId],
  );

  const handleCreateNote = useCallback(
    async (prefillTitle?: string, initialContent = '') => {
      await flushPendingSave();
      const linkedTitle = primaryItemTitle?.trim();
      const defaultTitle =
        prefillTitle?.trim() || (linkedTitle ? `Notas — ${linkedTitle}` : 'Nueva nota');
      const created = await createMutateAsyncRef.current({
        title: defaultTitle,
        content: initialContent || (prefillTitle?.trim() ? `# ${prefillTitle.trim()}\n\n` : ''),
        item_id: primaryItemId,
      });
      draftRef.current = null;
      setPickerOpen(false);
      onSelectNoteId(created.id);
      if (viewMode === 'preview') setViewMode('edit');
      window.setTimeout(() => textareaRef.current?.focus(), 40);
    },
    [flushPendingSave, onSelectNoteId, primaryItemId, primaryItemTitle, viewMode],
  );

  const handleCreateFromTemplate = useCallback(
    async (templateId: NoteTemplateId) => {
      await flushPendingSave();
      const created = await createMutateAsyncRef.current(
        buildCreateNoteInputFromTemplate(templateId, {
          itemId: primaryItemId,
        }),
      );
      draftRef.current = null;
      setPickerOpen(false);
      onSelectNoteId(created.id);
      if (viewMode === 'preview') setViewMode('edit');
      window.setTimeout(() => {
        if (templateId === 'blank') {
          textareaRef.current?.focus();
        } else {
          titleInputRef.current?.focus();
          titleInputRef.current?.select();
        }
      }, 40);
    },
    [flushPendingSave, onSelectNoteId, primaryItemId, viewMode],
  );

  // Consume quotes forwarded from the primary document reader.
  useEffect(() => {
    if (!pendingSplitNoteQuote || notesMetaQuery.isLoading) return;
    if (lastConsumedQuoteIdRef.current === pendingSplitNoteQuote.id) return;
    if (noteId && noteDetailQuery.isLoading) return;
    if (
      noteId === null &&
      primaryItemId &&
      autoSelectedForItemRef.current !== primaryItemId &&
      allNotes.some((n) => n.item_id === primaryItemId)
    ) {
      return;
    }

    lastConsumedQuoteIdRef.current = pendingSplitNoteQuote.id;
    const lines = pendingSplitNoteQuote.quote
      .trim()
      .split(/\r?\n/)
      .map((line) => `> ${line}`);
    const originSuffix =
      pendingSplitNoteQuote.itemTitle && draftRef.current?.itemId !== primaryItemId
        ? ` (${pendingSplitNoteQuote.itemTitle})`
        : '';
    lines.push(
      `>\n> — *${pendingSplitNoteQuote.unitLabel} ${pendingSplitNoteQuote.pageNumber}*${originSuffix}`,
    );
    const snippet = `${lines.join('\n')}\n\n`;
    consumeSplitNoteQuote();

    const current = draftRef.current;
    if (current) {
      const nextContent = appendQuoteBlock(current.content, snippet);
      scheduleDraftPatch({ content: nextContent });
      if (viewMode === 'preview') setViewMode('edit');
      showFeedback('Cita añadida a la nota.');
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(nextContent.length, nextContent.length);
      });
      return;
    }

    void handleCreateNote(undefined, snippet).then(() => {
      showFeedback('Nueva nota creada con la cita.');
    });
  }, [
    allNotes,
    consumeSplitNoteQuote,
    handleCreateNote,
    noteDetailQuery.isLoading,
    noteId,
    notesMetaQuery.isLoading,
    pendingSplitNoteQuote,
    primaryItemId,
    scheduleDraftPatch,
    showFeedback,
    viewMode,
  ]);

  const handleWikilinkClick = useCallback(
    (target: string) => {
      const normalized = target.trim().toLowerCase();
      const match = titleLookup.map.get(normalized);
      if (match) {
        selectNote(match.id);
        return;
      }
      const bookMatch = titleLookup.bookMap.get(normalized);
      if (bookMatch) {
        onOpenItemInInspector(bookMatch.id);
        return;
      }
      void handleCreateNote(target).then(() => {
        showFeedback(`Nota creada: [[${target}]]`);
      });
    },
    [
      handleCreateNote,
      onOpenItemInInspector,
      selectNote,
      showFeedback,
      titleLookup.bookMap,
      titleLookup.map,
    ],
  );

  const handleToggleChecklist = useCallback(
    (lineIndex: number, checked: boolean) => {
      const current = draftRef.current;
      if (!current) return;
      const lines = current.content.split(/\r?\n/);
      const targetLine = lines[lineIndex];
      if (targetLine === undefined) return;
      const updatedLine = targetLine.replace(CHECKLIST_LINE_RE, `$1${checked ? 'x' : ' '}$2`);
      if (updatedLine === targetLine) return;
      lines[lineIndex] = updatedLine;
      scheduleDraftPatch({ content: lines.join('\n') });
    },
    [scheduleDraftPatch],
  );

  const insertTextAtCursor = useCallback(
    (snippet: string, wrapSelection?: { before: string; after: string }) => {
      const current = draftRef.current;
      if (!current) return;
      const textarea = textareaRef.current;
      if (!textarea) {
        const prefix = current.content && !current.content.endsWith('\n') ? '\n\n' : '';
        scheduleDraftPatch({ content: `${current.content}${prefix}${snippet}` });
        return;
      }
      const start = textarea.selectionStart ?? current.content.length;
      const end = textarea.selectionEnd ?? current.content.length;
      const selected = current.content.slice(start, end);
      let nextContent: string;
      let nextStart: number;
      let nextEnd: number;
      if (wrapSelection) {
        const inner = selected || snippet;
        nextContent =
          current.content.slice(0, start) +
          wrapSelection.before +
          inner +
          wrapSelection.after +
          current.content.slice(end);
        nextStart = start + wrapSelection.before.length;
        nextEnd = nextStart + inner.length;
      } else {
        nextContent = current.content.slice(0, start) + snippet + current.content.slice(end);
        nextStart = start + snippet.length;
        nextEnd = nextStart;
      }
      scheduleDraftPatch({ content: nextContent });
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(nextStart, nextEnd);
      });
    },
    [scheduleDraftPatch],
  );

  const resolveNoteSnapshot = useCallback((note: NoteWithItem): NoteWithItem => {
    const currentDraft = draftRef.current;
    if (!currentDraft || currentDraft.id !== note.id) return note;
    const matchedBook = currentDraft.itemId
      ? bookOptionsRef.current.find((b) => b.id === currentDraft.itemId)
      : null;
    return {
      ...note,
      title: currentDraft.title.trim() || 'Nota sin título',
      content: currentDraft.content,
      folder: currentDraft.folder.trim(),
      tags: currentDraft.tags,
      item_id: currentDraft.itemId,
      item_title:
        currentDraft.itemId === note.item_id ? note.item_title : (matchedBook?.title ?? null),
      item_author:
        currentDraft.itemId === note.item_id ? note.item_author : (matchedBook?.author ?? null),
    };
  }, []);

  const handleTogglePin = useCallback(async () => {
    const active = selectedNoteRef.current;
    if (!active) return;
    await flushPendingSave();
    await updateMutateAsyncRef.current({
      id: active.id,
      patch: { is_pinned: active.is_pinned !== 1 },
    });
  }, [flushPendingSave]);

  const handleExportSingle = useCallback(async () => {
    const active = selectedNoteRef.current;
    if (!active) return;
    await flushPendingSave();
    const path = await exportSingleNoteToFile(resolveNoteSnapshot(active));
    if (path) showFeedback('Nota exportada en Markdown.');
  }, [flushPendingSave, resolveNoteSnapshot, showFeedback]);

  const handleCopyMarkdown = useCallback(async () => {
    const active = selectedNoteRef.current;
    if (!active) return;
    try {
      await navigator.clipboard.writeText(buildObsidianMarkdown(resolveNoteSnapshot(active)));
      showFeedback('Markdown copiado al portapapeles.');
    } catch {
      showFeedback('No se pudo copiar al portapapeles.');
    }
  }, [resolveNoteSnapshot, showFeedback]);

  const handleExportVault = useCallback(async () => {
    await flushPendingSave();
    const report = await exportNotesVaultToFolder();
    if (report) {
      showFeedback(`Bóveda exportada (${report.exportedCount} notas).`);
    }
  }, [flushPendingSave, showFeedback]);

  const handleAddTag = useCallback(
    (rawValue: string) => {
      const current = draftRef.current;
      if (!current) return;
      const parts = rawValue
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length === 0) return;
      scheduleDraftPatch({
        tags: normalizeNoteTags([...current.tags, ...parts]),
      });
      setTagInput('');
    },
    [scheduleDraftPatch],
  );

  const handleRemoveTag = useCallback(
    (tagToRemove: string) => {
      const current = draftRef.current;
      if (!current) return;
      scheduleDraftPatch({
        tags: current.tags.filter((t) => t !== tagToRemove),
      });
    },
    [scheduleDraftPatch],
  );

  const handleOpenInFullNotes = useCallback(() => {
    const activeId = selectedNoteIdRef.current;
    void flushPendingSave();
    if (activeId) {
      useNavigationStore.getState().openNote(activeId);
    } else {
      useNavigationStore.getState().navigate('notes');
    }
  }, [flushPendingSave]);

  const activeTitle = draft?.title || selectedNote?.title || 'Elegir nota...';

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Compact split-note selector strip */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-sidebar/50 px-3">
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 max-w-[300px] items-center gap-1.5 rounded-md border border-border/70 bg-background px-2 py-1 text-xs font-medium text-foreground outline-none transition-colors hover:border-accent-brand/50 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <NotebookPen className="size-3.5 shrink-0 text-accent-brand" />
              <span className="truncate">{activeTitle}</span>
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 p-0">
            <div className="border-b border-border p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  autoFocus
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="Buscar nota en todo el vault..."
                  className="h-7 pl-7 text-xs"
                />
              </div>
            </div>
            <ScrollArea className="max-h-72">
              <div className="space-y-2 p-1.5">
                {bookLinkedNotes.length > 0 ? (
                  <div>
                    <p className="px-2 py-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                      Notas de este libro
                    </p>
                    {bookLinkedNotes.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => selectNote(entry.id)}
                        className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-foreground">{entry.title}</p>
                          {entry.folder ? (
                            <p className="truncate text-[10px] text-muted-foreground">
                              {entry.folder}
                            </p>
                          ) : null}
                        </div>
                        {entry.id === noteId ? (
                          <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[9.5px]">
                            Activa
                          </Badge>
                        ) : null}
                      </button>
                    ))}
                  </div>
                ) : null}

                {otherVaultNotes.length > 0 ? (
                  <div>
                    <p className="px-2 py-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                      Otras notas del vault
                    </p>
                    {otherVaultNotes.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => selectNote(entry.id)}
                        className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-foreground">{entry.title}</p>
                          <p className="truncate text-[10px] text-muted-foreground">
                            {entry.item_title ?? entry.folder ?? 'Nota suelta'}
                          </p>
                        </div>
                        {entry.id === noteId ? (
                          <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[9.5px]">
                            Activa
                          </Badge>
                        ) : null}
                      </button>
                    ))}
                  </div>
                ) : null}

                {bookLinkedNotes.length === 0 && otherVaultNotes.length === 0 ? (
                  <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                    Sin notas coincidentes.
                  </p>
                ) : null}
              </div>
            </ScrollArea>
          </PopoverContent>
        </Popover>

        <div className="flex shrink-0 items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={createNoteMutation.isPending}
                className="h-6 gap-1 px-2 text-[11px]"
              >
                <Plus className="size-3" />
                <span>Nueva</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                Nueva nota vinculada al libro
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {NOTE_TEMPLATES.map((template) => (
                <DropdownMenuItem
                  key={template.id}
                  onSelect={() => void handleCreateFromTemplate(template.id)}
                  className="flex items-start gap-2 py-1.5 text-xs"
                >
                  <FileText className="mt-0.5 size-3.5 shrink-0 text-accent-brand" />
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">{template.name}</p>
                    <p className="text-[10.5px] text-muted-foreground">{template.description}</p>
                  </div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Abrir en sección de Notas"
            title="Abrir en sección completa de Notas"
            onClick={handleOpenInFullNotes}
          >
            <Maximize2 className="size-3" />
          </Button>
        </div>
      </div>

      {noteDetailQuery.isError && noteId && (!selectedNote || !draft || draft.id !== noteId) ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-sm space-y-2 rounded-xl border border-border bg-secondary/20 px-5 py-6 text-center">
            <p className="text-sm font-semibold text-foreground">No se pudo cargar la nota</p>
            <p className="text-xs text-muted-foreground">
              Comprueba tu biblioteca local e inténtalo de nuevo.
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void noteDetailQuery.refetch()}
            >
              Reintentar
            </Button>
          </div>
        </div>
      ) : notesMetaQuery.isLoading ||
        (noteId && (!selectedNote || !draft || draft.id !== noteId)) ? (
        <div className="flex-1 space-y-3 p-5">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-9 w-full rounded-md" />
          <Skeleton className="h-64 w-full rounded-lg" />
        </div>
      ) : !selectedNote || !draft ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-sm rounded-xl border border-dashed border-border bg-secondary/20 px-5 py-8 text-center">
            <NotebookPen className="mx-auto size-6 text-accent-brand" />
            <p className="mt-3 text-sm font-semibold tracking-tight text-foreground">
              Trabaja con una nota larga junto al documento
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              Crea una nota vinculada a este libro o elige cualquier nota de tu vault. Las citas que
              envíes desde el lector aparecerán aquí al instante.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                size="xs"
                disabled={createNoteMutation.isPending}
                onClick={() => void handleCreateNote()}
                className="gap-1"
              >
                <Plus className="size-3" />
                Crear nota nueva
              </Button>
              {allNotes.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => setPickerOpen(true)}
                >
                  Elegir existente ({allNotes.length})
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          onFocusCapture={() => {
            if (!bookOptionsEnabled) setBookOptionsEnabled(true);
          }}
          onPointerDownCapture={() => {
            if (!bookOptionsEnabled) setBookOptionsEnabled(true);
          }}
        >
          <NoteEditorPane
            noteId={selectedNote.id}
            isPinned={selectedNote.is_pinned === 1}
            draft={draft}
            deferredPreviewContent={deferredPreviewContent}
            viewMode={viewMode}
            saveStatus={saveStatus}
            tagInput={tagInput}
            uniqueFolders={uniqueFolders}
            noteOptions={allNotes}
            bookOptions={bookOptions}
            existingTitles={titleLookup.titles}
            titleInputRef={titleInputRef}
            textareaRef={textareaRef}
            onViewModeChange={setViewMode}
            onRetrySave={() => void flushPendingSave()}
            onTogglePin={() => void handleTogglePin()}
            onExportSingle={() => void handleExportSingle()}
            onCopyMarkdown={() => void handleCopyMarkdown()}
            onExportVault={() => void handleExportVault()}
            onRequestDelete={() => setNotePendingDelete(toNoteMeta(selectedNote))}
            onPatchDraft={scheduleDraftPatch}
            onTagInputChange={setTagInput}
            onAddTag={handleAddTag}
            onRemoveTag={handleRemoveTag}
            onInsertText={insertTextAtCursor}
            onWikilinkClick={handleWikilinkClick}
            onToggleChecklist={handleToggleChecklist}
            onOpenItem={onOpenItemInInspector}
            onOpenReader={onOpenBookInPrimary}
            onSelectNote={selectNote}
          />
        </div>
      )}

      {feedbackMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="absolute bottom-4 left-4 z-20 rounded-lg border border-border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md"
        >
          {feedbackMessage}
        </div>
      ) : null}

      <ConfirmDialog
        open={Boolean(notePendingDelete)}
        onOpenChange={(open) => {
          if (!open && !deleteNoteMutation.isPending) {
            setNotePendingDelete(null);
            setDeleteError(null);
          }
        }}
        title="Eliminar nota"
        description={
          notePendingDelete
            ? `Se eliminará permanentemente la nota "${notePendingDelete.title}".`
            : ''
        }
        errorMessage={deleteError}
        isPending={deleteNoteMutation.isPending}
        onConfirm={async () => {
          if (!notePendingDelete) return;
          const deleteId = notePendingDelete.id;
          const savedPatch = getPendingPatch(deleteId);
          setDeleteError(null);
          try {
            await discardAndWait(deleteId);
            await deleteNoteMutation.mutateAsync(deleteId);
            setNotePendingDelete(null);
            if (noteId === deleteId) {
              draftRef.current = null;
              onSelectNoteId(null);
            }
          } catch (err) {
            if (savedPatch) {
              scheduleSave(deleteId, savedPatch);
            }
            setDeleteError(err instanceof Error ? err.message : 'No se pudo eliminar la nota.');
          }
        }}
      />
    </div>
  );
}
