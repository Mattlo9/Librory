import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, FileText, NotebookPen, Plus } from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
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
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import {
  NoteEditorPane,
  type NoteDraft,
  type NoteEditorViewMode,
} from '@/features/notes/components/NoteEditorPane';
import {
  buildNoteSnippet,
  NotesSidebar,
  type ActiveNoteDraftSummary,
} from '@/features/notes/components/NotesSidebar';
import { useNoteAutosave } from '@/features/notes/hooks/useNoteAutosave';
import {
  toNoteMeta,
  useCreateNote,
  useDeleteNote,
  useNoteDetail,
  useNotesMetaList,
  useSearchNotesFts,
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
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { queryKeys } from '@/query/keys';
import { getNoteById, normalizeNoteTags } from '@/services/noteRepository';
import { useNavigationStore } from '@/store/navigationStore';
import { useReaderWorkspaceStore } from '@/store/readerWorkspaceStore';
import type {
  NoteMetaWithItem,
  NoteWithItem,
  PomodoroBookOption,
  UpdateNoteInput,
} from '@/types/domain';

interface NotesViewProps {
  onOpenItem: (itemId: string) => void;
  onOpenReader: (itemId: string) => void;
}

const FOLDER_COLLATOR = new Intl.Collator('es');
const CHECKLIST_LINE_RE = /^(\s*[-*]\s+\[)[ xX](\])/;
const EMPTY_NOTES_META: NoteMetaWithItem[] = [];
const EMPTY_BOOK_OPTIONS: PomodoroBookOption[] = [];

/**
 * Obsidian-style Markdown notes workspace backed by lightweight SQLite metadata projections,
 * on-demand note body loading, SQLite backlinks, and shared debounced autosave.
 */
export function NotesView({ onOpenItem, onOpenReader }: NotesViewProps) {
  const queryClient = useQueryClient();
  const notesMetaQuery = useNotesMetaList(true);
  const bookOptionsQuery = usePomodoroBookOptions(true);
  const createNoteMutation = useCreateNote();
  const updateNoteMutation = useUpdateNote();
  const deleteNoteMutation = useDeleteNote();
  const pendingNoteId = useNavigationStore((s) => s.pendingNoteId);
  const clearPendingNoteId = useNavigationStore((s) => s.clearPendingNoteId);
  const openReaderInSplit = useNavigationStore((s) => s.openReaderInSplit);
  const readerTabsCount = useReaderWorkspaceStore((s) => s.tabs.length);

  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [bookFilterId, setBookFilterId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebouncedValue(searchQuery, 150);
  const isSearching = debouncedSearch.trim().length > 0;
  const searchNotesQuery = useSearchNotesFts(debouncedSearch, isSearching, {
    folder: folderFilter,
    itemId: bookFilterId,
    unlinkedOnly: bookFilterId === '__none__',
  });

  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<NoteEditorViewMode>('split');
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [notePendingDelete, setNotePendingDelete] = useState<NoteMetaWithItem | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const noteDetailQuery = useNoteDetail(selectedNoteId);
  const selectedNote = noteDetailQuery.data ?? null;

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const draftRef = useRef<NoteDraft | null>(null);
  const selectedNoteIdRef = useRef<string | null>(selectedNoteId);
  const selectedNoteRef = useRef<NoteWithItem | null>(selectedNote);
  const bookOptionsRef = useRef(bookOptionsQuery.data ?? EMPTY_BOOK_OPTIONS);
  const updateMutateAsyncRef = useRef(updateNoteMutation.mutateAsync);
  const createMutateAsyncRef = useRef(createNoteMutation.mutateAsync);

  const allNotes = notesMetaQuery.data ?? EMPTY_NOTES_META;
  const bookOptions = bookOptionsQuery.data ?? EMPTY_BOOK_OPTIONS;

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    selectedNoteIdRef.current = selectedNoteId;
  }, [selectedNoteId]);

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
    }, 2800);
  }, []);

  const showFeedbackRef = useRef(showFeedback);
  useEffect(() => {
    showFeedbackRef.current = showFeedback;
  }, [showFeedback]);

  const applyOptimisticCachePatch = useCallback(
    (noteId: string, patch: UpdateNoteInput) => {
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
        prev?.map((entry) => (entry.id === noteId ? applyPatchToMeta(entry) : entry)),
      );

      queryClient.setQueryData<NoteWithItem | null>(queryKeys.noteDetail(noteId), (prev) => {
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
    getGlobalStatus,
  } = useNoteAutosave({
    persist: (noteId, patch) => updateMutateAsyncRef.current({ id: noteId, patch }),
    onOptimisticPatch: applyOptimisticCachePatch,
    onError: (_noteId, error) => {
      console.error('Error guardando nota:', error);
      showFeedbackRef.current('No se pudo guardar la nota. Revisa el botón Reintentar.');
    },
  });

  const uniqueFolders = useMemo(() => {
    const folderSet = new Set<string>();
    for (const note of allNotes) {
      const f = note.folder.trim();
      if (f) folderSet.add(f);
    }
    return Array.from(folderSet).toSorted(FOLDER_COLLATOR.compare);
  }, [allNotes]);

  const titleLookup = useMemo(() => {
    const map = new Map<string, NoteMetaWithItem>();
    const bookMap = new Map<string, PomodoroBookOption>();
    const titles = new Set<string>();
    for (const note of allNotes) {
      const key = note.title.trim().toLowerCase();
      if (key) {
        titles.add(key);
        if (!map.has(key)) {
          map.set(key, note);
        }
      }
    }
    for (const book of bookOptions) {
      const key = book.title.trim().toLowerCase();
      if (key) {
        titles.add(key);
        if (!bookMap.has(key)) {
          bookMap.set(key, book);
        }
      }
    }
    return { map, bookMap, titles };
  }, [allNotes, bookOptions]);

  const sourcePool = useMemo(() => {
    if (isSearching) {
      return searchNotesQuery.data ?? EMPTY_NOTES_META;
    }
    return allNotes;
  }, [isSearching, searchNotesQuery.data, allNotes]);

  const filteredNotes = useMemo(() => {
    return sourcePool.filter((note) => {
      if (folderFilter === '__root__' && note.folder.trim() !== '') {
        return false;
      }
      if (
        folderFilter !== 'all' &&
        folderFilter !== '__root__' &&
        note.folder.trim() !== folderFilter
      ) {
        return false;
      }
      if (bookFilterId === '__none__' && note.item_id !== null) {
        return false;
      }
      if (bookFilterId !== 'all' && bookFilterId !== '__none__' && note.item_id !== bookFilterId) {
        return false;
      }
      return true;
    });
  }, [sourcePool, folderFilter, bookFilterId]);

  useEffect(() => {
    if (!pendingNoteId) return;
    if (pendingNoteId === selectedNoteIdRef.current) {
      clearPendingNoteId();
      return;
    }
    void flushPendingSave();
    draftRef.current = null;
    setDraft(null);
    setSelectedNoteId(pendingNoteId);
    clearPendingNoteId();
  }, [pendingNoteId, flushPendingSave, clearPendingNoteId]);

  useEffect(() => {
    if (notesMetaQuery.isLoading || pendingNoteId) {
      return;
    }
    if (allNotes.length === 0) {
      if (selectedNoteId !== null && selectedNote?.id !== selectedNoteId) {
        setSelectedNoteId(null);
      }
      return;
    }
    if (
      selectedNoteId &&
      (allNotes.some((n) => n.id === selectedNoteId) || selectedNote?.id === selectedNoteId)
    ) {
      return;
    }
    const first = filteredNotes[0] ?? allNotes[0];
    if (first) {
      setSelectedNoteId(first.id);
    }
  }, [
    notesMetaQuery.isLoading,
    pendingNoteId,
    allNotes,
    filteredNotes,
    selectedNoteId,
    selectedNote?.id,
  ]);

  // Sync draft only when switching to a different loaded note so active typing is preserved.
  useEffect(() => {
    if (!selectedNote || selectedNote.id !== selectedNoteId) {
      if (selectedNoteId === null) {
        draftRef.current = null;
        setDraft(null);
      }
      return;
    }
    if (draftRef.current && draftRef.current.id === selectedNote.id) {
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
    const nextStatus = getNoteStatus(selectedNote.id);
    setSaveStatus(getGlobalStatus() === 'error' ? 'error' : nextStatus);
  }, [
    selectedNote,
    selectedNoteId,
    getPendingPatch,
    getNoteStatus,
    getGlobalStatus,
    setSaveStatus,
  ]);

  const draftContent = draft?.content ?? '';
  const deferredPreviewContent = useDeferredValue(draftContent);

  const draftId = draft?.id ?? null;
  const draftTitle = draft?.title ?? '';
  const draftFolder = draft?.folder ?? '';
  const draftItemId = draft?.itemId ?? null;
  const selectedDraftSummary = useMemo<ActiveNoteDraftSummary | null>(() => {
    if (!draftId) return null;
    return {
      id: draftId,
      title: draftTitle,
      snippet: deferredPreviewContent ? buildNoteSnippet(deferredPreviewContent) : 'Nota vacía',
      folder: draftFolder,
      itemId: draftItemId,
    };
  }, [draftId, draftTitle, deferredPreviewContent, draftFolder, draftItemId]);

  const selectNote = useCallback(
    (nextId: string) => {
      if (nextId === selectedNoteIdRef.current) return;
      void flushPendingSave();
      draftRef.current = null;
      setDraft(null);
      setSelectedNoteId(nextId);
    },
    [flushPendingSave],
  );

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

  const handleCreateNote = useCallback(
    async (prefillTitle?: string) => {
      await flushPendingSave();
      const defaultFolder =
        folderFilter !== 'all' && folderFilter !== '__root__' ? folderFilter : '';
      const defaultItemId =
        bookFilterId !== 'all' && bookFilterId !== '__none__' ? bookFilterId : null;

      const created = await createMutateAsyncRef.current({
        title: prefillTitle?.trim() || 'Nueva nota',
        content: prefillTitle?.trim() ? `# ${prefillTitle.trim()}\n\n` : '',
        folder: defaultFolder,
        item_id: defaultItemId,
      });

      draftRef.current = null;
      setSelectedNoteId(created.id);
      if (viewMode === 'preview') {
        setViewMode('split');
      }
      window.setTimeout(() => {
        textareaRef.current?.focus();
      }, 30);
    },
    [flushPendingSave, folderFilter, bookFilterId, viewMode],
  );

  const handleCreateFromTemplate = useCallback(
    async (templateId: NoteTemplateId) => {
      await flushPendingSave();
      const activeFolder =
        folderFilter !== 'all' && folderFilter !== '__root__' ? folderFilter : undefined;
      const defaultItemId =
        bookFilterId !== 'all' && bookFilterId !== '__none__' ? bookFilterId : null;

      const created = await createMutateAsyncRef.current(
        buildCreateNoteInputFromTemplate(templateId, {
          folder: activeFolder,
          itemId: defaultItemId,
        }),
      );

      draftRef.current = null;
      setSelectedNoteId(created.id);
      if (viewMode === 'preview') {
        setViewMode('split');
      }
      window.setTimeout(() => {
        if (templateId === 'blank') {
          textareaRef.current?.focus();
        } else {
          titleInputRef.current?.focus();
          titleInputRef.current?.select();
        }
      }, 30);
    },
    [flushPendingSave, folderFilter, bookFilterId, viewMode],
  );

  const handleWikilinkClickImpl = useCallback(
    async (target: string) => {
      const normalized = target.trim().toLowerCase();
      const match = titleLookup.map.get(normalized);
      if (match) {
        selectNote(match.id);
        return;
      }
      const bookMatch = titleLookup.bookMap.get(normalized);
      if (bookMatch) {
        onOpenItem(bookMatch.id);
        return;
      }
      await handleCreateNote(target);
      showFeedback(`Nota creada: [[${target}]]`);
    },
    [titleLookup.map, titleLookup.bookMap, selectNote, onOpenItem, handleCreateNote, showFeedback],
  );

  const handleWikilinkClickRef = useRef(handleWikilinkClickImpl);
  useEffect(() => {
    handleWikilinkClickRef.current = handleWikilinkClickImpl;
  }, [handleWikilinkClickImpl]);

  const handleWikilinkClick = useCallback((target: string) => {
    void handleWikilinkClickRef.current(target);
  }, []);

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
      let nextCursorStart: number;
      let nextCursorEnd: number;

      if (wrapSelection) {
        const inner = selected || snippet;
        nextContent =
          current.content.slice(0, start) +
          wrapSelection.before +
          inner +
          wrapSelection.after +
          current.content.slice(end);
        nextCursorStart = start + wrapSelection.before.length;
        nextCursorEnd = nextCursorStart + inner.length;
      } else {
        nextContent = current.content.slice(0, start) + snippet + current.content.slice(end);
        nextCursorStart = start + snippet.length;
        nextCursorEnd = nextCursorStart;
      }

      scheduleDraftPatch({ content: nextContent });

      window.requestAnimationFrame(() => {
        if (!textareaRef.current) return;
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCursorStart, nextCursorEnd);
      });
    },
    [scheduleDraftPatch],
  );

  const resolveNoteSnapshot = useCallback((note: NoteWithItem): NoteWithItem => {
    const currentDraft = draftRef.current;
    if (!currentDraft || currentDraft.id !== note.id) {
      return note;
    }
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

  const loadFullNoteForAction = useCallback(
    async (meta: NoteMetaWithItem): Promise<NoteWithItem | null> => {
      if (meta.id === selectedNoteIdRef.current) {
        await flushPendingSave();
        if (selectedNoteRef.current && selectedNoteRef.current.id === meta.id) {
          return resolveNoteSnapshot(selectedNoteRef.current);
        }
      }
      return getNoteById(meta.id);
    },
    [flushPendingSave, resolveNoteSnapshot],
  );

  const handleExportSingle = useCallback(
    async (targetMeta?: NoteMetaWithItem) => {
      const noteToExport = targetMeta
        ? await loadFullNoteForAction(targetMeta)
        : await (async () => {
            if (!selectedNoteRef.current) return null;
            await flushPendingSave();
            return resolveNoteSnapshot(selectedNoteRef.current);
          })();
      if (!noteToExport) return;
      try {
        const path = await exportSingleNoteToFile(noteToExport);
        if (path) {
          showFeedback('Nota exportada en formato Markdown.');
        }
      } catch (error) {
        showFeedback(error instanceof Error ? error.message : 'No se pudo exportar la nota.');
      }
    },
    [flushPendingSave, loadFullNoteForAction, resolveNoteSnapshot, showFeedback],
  );

  const handleCopyMarkdown = useCallback(
    async (targetMeta?: NoteMetaWithItem) => {
      const noteToCopy = targetMeta
        ? await loadFullNoteForAction(targetMeta)
        : selectedNoteRef.current
          ? resolveNoteSnapshot(selectedNoteRef.current)
          : null;
      if (!noteToCopy) return;
      try {
        await navigator.clipboard.writeText(buildObsidianMarkdown(noteToCopy));
        showFeedback('Markdown con frontmatter copiado al portapapeles.');
      } catch {
        showFeedback('No se pudo copiar al portapapeles.');
      }
    },
    [loadFullNoteForAction, resolveNoteSnapshot, showFeedback],
  );

  const handleTogglePinNote = useCallback(
    async (note: { id: string; is_pinned: number }) => {
      if (note.id === selectedNoteIdRef.current) {
        await flushPendingSave();
      }
      const nextPinned = note.is_pinned !== 1;
      try {
        await updateMutateAsyncRef.current({
          id: note.id,
          patch: { is_pinned: nextPinned },
        });
        showFeedback(nextPinned ? 'Nota fijada.' : 'Nota desfijada.');
      } catch (error) {
        showFeedback(error instanceof Error ? error.message : 'No se pudo actualizar la nota.');
      }
    },
    [flushPendingSave, showFeedback],
  );

  const handleDuplicateNote = useCallback(
    async (meta: NoteMetaWithItem) => {
      const snap = await loadFullNoteForAction(meta);
      if (!snap) return;
      try {
        const created = await createMutateAsyncRef.current({
          title: `${snap.title} (copia)`,
          content: snap.content,
          folder: snap.folder,
          tags: snap.tags,
          item_id: snap.item_id,
          is_pinned: false,
        });
        draftRef.current = null;
        setSelectedNoteId(created.id);
        showFeedback('Nota duplicada.');
      } catch (error) {
        showFeedback(error instanceof Error ? error.message : 'No se pudo duplicar la nota.');
      }
    },
    [loadFullNoteForAction, showFeedback],
  );

  const handleRenameNote = useCallback(
    (meta: NoteMetaWithItem) => {
      selectNote(meta.id);
      window.setTimeout(() => {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
      }, 60);
    },
    [selectNote],
  );

  const handleExportVault = useCallback(async () => {
    await flushPendingSave();
    if (allNotes.length === 0) {
      showFeedback('No hay notas para exportar.');
      return;
    }
    try {
      const report = await exportNotesVaultToFolder();
      if (report) {
        showFeedback(
          `Bóveda exportada: ${report.exportedCount} ${report.exportedCount === 1 ? 'nota' : 'notas'} en ${report.rootDir}`,
        );
      }
    } catch (error) {
      showFeedback(error instanceof Error ? error.message : 'No se pudo exportar la bóveda.');
    }
  }, [allNotes.length, flushPendingSave, showFeedback]);

  const handleAddTag = useCallback(
    (rawValue: string) => {
      const current = draftRef.current;
      if (!current) return;
      const parts = rawValue
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length === 0) return;

      const merged = normalizeNoteTags([...current.tags, ...parts]);
      scheduleDraftPatch({ tags: merged });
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

  const handleRequestDeleteMeta = useCallback((meta: NoteMetaWithItem) => {
    setNotePendingDelete(meta);
  }, []);

  const onCreateNoteClick = useCallback(() => {
    void handleCreateNote();
  }, [handleCreateNote]);

  const onCreateFromTemplateClick = useCallback(
    (templateId: NoteTemplateId) => {
      void handleCreateFromTemplate(templateId);
    },
    [handleCreateFromTemplate],
  );

  const onExportVaultClick = useCallback(() => {
    void handleExportVault();
  }, [handleExportVault]);

  const onTogglePinMetaClick = useCallback(
    (note: NoteMetaWithItem) => {
      void handleTogglePinNote(note);
    },
    [handleTogglePinNote],
  );

  const onDuplicateMetaClick = useCallback(
    (note: NoteMetaWithItem) => {
      void handleDuplicateNote(note);
    },
    [handleDuplicateNote],
  );

  const onExportSingleMetaClick = useCallback(
    (note: NoteMetaWithItem) => {
      void handleExportSingle(note);
    },
    [handleExportSingle],
  );

  const onCopyMarkdownMetaClick = useCallback(
    (note: NoteMetaWithItem) => {
      void handleCopyMarkdown(note);
    },
    [handleCopyMarkdown],
  );

  const onRetrySaveClick = useCallback(() => {
    void flushPendingSave();
  }, [flushPendingSave]);

  const onTogglePinSelectedClick = useCallback(() => {
    const current = selectedNoteRef.current;
    if (current) void handleTogglePinNote(current);
  }, [handleTogglePinNote]);

  const onExportSingleSelectedClick = useCallback(() => {
    void handleExportSingle();
  }, [handleExportSingle]);

  const onCopyMarkdownSelectedClick = useCallback(() => {
    void handleCopyMarkdown();
  }, [handleCopyMarkdown]);

  const onRequestDeleteSelectedClick = useCallback(() => {
    const current = selectedNoteRef.current;
    if (current) setNotePendingDelete(toNoteMeta(current));
  }, []);

  const onOpenBesideReaderClick = useCallback(() => {
    const current = selectedNoteRef.current;
    if (!current) return;
    openReaderInSplit({
      kind: 'note',
      noteId: current.id,
      fallbackBookItemId: draftRef.current?.itemId ?? current.item_id,
    });
  }, [openReaderInSplit]);

  if (notesMetaQuery.isLoading) {
    return (
      <div className="flex h-full min-h-0 flex-1 overflow-hidden">
        <div className="w-72 shrink-0 space-y-3 border-r border-border p-4">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          {Array.from({ length: 5 }, (_, idx) => (
            <Skeleton key={idx} className="h-16 w-full rounded-lg" />
          ))}
        </div>
        <div className="flex-1 space-y-4 p-6">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-64 w-full rounded-lg" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      <NotesSidebar
        totalCount={allNotes.length}
        notes={filteredNotes}
        selectedNoteId={selectedNoteId}
        draftOverride={selectedDraftSummary}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        folderFilter={folderFilter}
        onFolderFilterChange={setFolderFilter}
        uniqueFolders={uniqueFolders}
        bookFilterId={bookFilterId}
        onBookFilterIdChange={setBookFilterId}
        bookOptions={bookOptions}
        createPending={createNoteMutation.isPending}
        onCreateNote={onCreateNoteClick}
        onCreateFromTemplate={onCreateFromTemplateClick}
        onExportVault={onExportVaultClick}
        onSelectNote={selectNote}
        onTogglePin={onTogglePinMetaClick}
        onRename={handleRenameNote}
        onDuplicate={onDuplicateMetaClick}
        onExportSingle={onExportSingleMetaClick}
        onCopyMarkdown={onCopyMarkdownMetaClick}
        onOpenReader={onOpenReader}
        onOpenItem={onOpenItem}
        onRequestDelete={handleRequestDeleteMeta}
      />

      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {selectedNoteId && (!selectedNote || !draft || draft.id !== selectedNoteId) ? (
          <div className="flex-1 space-y-4 p-6">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-10 w-full rounded-md" />
            <Skeleton className="h-64 w-full rounded-lg" />
          </div>
        ) : !selectedNote || !draft ? (
          <div className="flex flex-1 items-center justify-center p-8">
            <EmptyState
              icon={<NotebookPen className="size-5" />}
              title="Tu espacio de notas Markdown"
              description="Redacta apuntes con [[wikilinks]], checklists, etiquetas y citas de tus libros, y expórtalos cuando quieras en formato compatible con Obsidian."
              actions={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={createNoteMutation.isPending}
                    onClick={() => void handleCreateNote()}
                  >
                    <Plus className="size-4" />
                    Crear primera nota
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={createNoteMutation.isPending}
                        className="gap-1.5"
                      >
                        <FileText className="size-4" />
                        <span>Desde plantilla</span>
                        <ChevronDown className="size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="center" className="w-64">
                      <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                        Plantillas de notas
                      </DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      {NOTE_TEMPLATES.map((template) => (
                        <DropdownMenuItem
                          key={template.id}
                          onSelect={() => void handleCreateFromTemplate(template.id)}
                          className="flex items-start gap-2 py-2"
                        >
                          <FileText className="mt-0.5 size-3.5 shrink-0 text-accent-brand" />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-foreground">{template.name}</p>
                            <p className="text-[10.5px] text-muted-foreground">
                              {template.description}
                            </p>
                          </div>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              }
            />
          </div>
        ) : (
          <NoteEditorPane
            noteId={selectedNote.id}
            backlinkTitle={selectedNote.title}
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
            onRetrySave={onRetrySaveClick}
            onTogglePin={onTogglePinSelectedClick}
            onExportSingle={onExportSingleSelectedClick}
            onCopyMarkdown={onCopyMarkdownSelectedClick}
            onExportVault={onExportVaultClick}
            onRequestDelete={onRequestDeleteSelectedClick}
            onPatchDraft={scheduleDraftPatch}
            onTagInputChange={setTagInput}
            onAddTag={handleAddTag}
            onRemoveTag={handleRemoveTag}
            onInsertText={insertTextAtCursor}
            onWikilinkClick={handleWikilinkClick}
            onToggleChecklist={handleToggleChecklist}
            onOpenItem={onOpenItem}
            onOpenReader={onOpenReader}
            onSelectNote={selectNote}
            onOpenBesideReader={
              selectedNote.item_id || readerTabsCount > 0 ? onOpenBesideReaderClick : undefined
            }
          />
        )}

        {feedbackMessage ? (
          <div
            role="status"
            aria-live="polite"
            className="absolute bottom-5 left-5 z-20 rounded-lg border border-border bg-popover px-3.5 py-2 text-xs text-popover-foreground shadow-md"
          >
            {feedbackMessage}
          </div>
        ) : null}
      </div>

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
            if (selectedNoteId === deleteId) {
              draftRef.current = null;
              setSelectedNoteId(null);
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
