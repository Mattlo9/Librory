import { create } from 'zustand';
import { isSafeHttpUrl } from '@/lib/validation';
import { useReaderWorkspaceStore } from '@/store/readerWorkspaceStore';
import { useSelectionStore } from '@/store/selectionStore';
import type { ItemStatus, ItemType, NavigationSection } from '@/types/domain';

export function isSameNavigationSection(
  a: NavigationSection,
  b: NavigationSection,
): boolean {
  if (typeof a === 'string' && typeof b === 'string') {
    return a === b;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    if (a.kind !== b.kind) return false;
    return a.kind === 'shelf' && b.kind === 'shelf'
      ? a.shelfId === b.shelfId
      : a.kind === 'tag' && b.kind === 'tag'
        ? a.tagId === b.tagId
        : false;
  }
  return false;
}

export function getNavigationSectionKey(section: NavigationSection): string {
  if (typeof section === 'string') return section;
  return section.kind === 'shelf' ? `shelf:${section.shelfId}` : `tag:${section.tagId}`;
}

const MAX_HISTORY_ENTRIES = 50;

export interface NavigationState {
  activeSection: NavigationSection;
  history: NavigationSection[];
  historyIndex: number;
  activeTypeFilter: ItemType | 'all';
  activeStatusFilter: ItemStatus | 'all';
  commandPaletteOpen: boolean;
  saveArticleDialogOpen: boolean;
  selectedItemId: string | null;
  coverEditorItemId: string | null;
  readerTarget: { itemId: string; page?: number; searchQuery?: string } | null;
  pendingNoteId: string | null;
  contentSearchQuery: string;
  contentSearchItemId: string | null;
  liveCoverSize: number | null;
  liveListCoverSize: number | null;
  pendingExternalUrl: string | null;

  navigate: (section: NavigationSection) => void;
  setActiveSection: (section: NavigationSection) => void;
  goBack: () => void;
  goForward: () => void;
  setActiveTypeFilter: (type: ItemType | 'all') => void;
  setActiveStatusFilter: (status: ItemStatus | 'all') => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSaveArticleDialogOpen: (open: boolean) => void;
  setSelectedItemId: (id: string | null) => void;
  setCoverEditorItemId: (id: string | null) => void;
  openReader: (itemId: string, page?: number, searchQuery?: string) => void;
  openReaderInSplit: (
    target:
      | { kind: 'book'; itemId: string; page?: number; searchQuery?: string }
      | {
          kind: 'note';
          noteId?: string | null;
          fallbackBookItemId?: string | null;
        },
  ) => void;
  resumeReader: () => void;
  closeReader: () => void;
  openNote: (noteId: string) => void;
  clearPendingNoteId: () => void;
  setContentSearchQuery: (query: string) => void;
  setContentSearchItemId: (itemId: string | null) => void;
  openContentSearch: (query?: string, itemId?: string | null) => void;
  setLiveCoverSize: (size: number | null) => void;
  setLiveListCoverSize: (size: number | null) => void;
  requestOpenExternalUrl: (url: string) => void;
  clearPendingExternalUrl: () => void;
}

export const useNavigationStore = create<NavigationState>((set, get) => ({
  activeSection: 'all',
  history: ['all'],
  historyIndex: 0,
  activeTypeFilter: 'all',
  activeStatusFilter: 'all',
  commandPaletteOpen: false,
  saveArticleDialogOpen: false,
  selectedItemId: null,
  coverEditorItemId: null,
  readerTarget: null,
  pendingNoteId: null,
  contentSearchQuery: '',
  contentSearchItemId: null,
  liveCoverSize: null,
  liveListCoverSize: null,
  pendingExternalUrl: null,

  navigate: (section) => {
    const { activeSection, history, historyIndex, readerTarget } = get();
    if (isSameNavigationSection(activeSection, section)) {
      if (readerTarget !== null) {
        set({ readerTarget: null });
      }
      return;
    }
    const nextHistory = history.slice(0, historyIndex + 1);
    nextHistory.push(section);
    const boundedHistory =
      nextHistory.length > MAX_HISTORY_ENTRIES
        ? nextHistory.slice(nextHistory.length - MAX_HISTORY_ENTRIES)
        : nextHistory;
    set((state) => ({
      activeSection: section,
      history: boundedHistory,
      historyIndex: boundedHistory.length - 1,
      readerTarget: null,
      activeStatusFilter:
        section === 'inbox' ? 'all' : state.activeStatusFilter,
    }));
    useSelectionStore.getState().clearSelection();
  },

  setActiveSection: (section) => get().navigate(section),

  goBack: () => {
    const { history, historyIndex } = get();
    if (historyIndex <= 0) return;
    const target = history[historyIndex - 1];
    if (!target) return;
    set((state) => ({
      activeSection: target,
      historyIndex: historyIndex - 1,
      readerTarget: null,
      activeStatusFilter:
        target === 'inbox' ? 'all' : state.activeStatusFilter,
    }));
    useSelectionStore.getState().clearSelection();
  },

  goForward: () => {
    const { history, historyIndex } = get();
    if (historyIndex >= history.length - 1) return;
    const target = history[historyIndex + 1];
    if (!target) return;
    set((state) => ({
      activeSection: target,
      historyIndex: historyIndex + 1,
      readerTarget: null,
      activeStatusFilter:
        target === 'inbox' ? 'all' : state.activeStatusFilter,
    }));
    useSelectionStore.getState().clearSelection();
  },

  setActiveTypeFilter: (activeTypeFilter) => {
    set({ activeTypeFilter });
    useSelectionStore.getState().clearSelection();
  },

  setActiveStatusFilter: (activeStatusFilter) => {
    set({ activeStatusFilter });
    useSelectionStore.getState().clearSelection();
  },

  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  setSaveArticleDialogOpen: (saveArticleDialogOpen) =>
    set({ saveArticleDialogOpen }),

  setSelectedItemId: (selectedItemId) =>
    set((state) => ({
      selectedItemId,
      readerTarget: selectedItemId ? null : state.readerTarget,
    })),

  setCoverEditorItemId: (coverEditorItemId) => set({ coverEditorItemId }),

  openReader: (itemId, page, searchQuery) => {
    useReaderWorkspaceStore.getState().openTab(itemId, { page, searchQuery });
    set({
      readerTarget: { itemId, page, searchQuery },
      selectedItemId: null,
      coverEditorItemId: null,
      commandPaletteOpen: false,
      saveArticleDialogOpen: false,
    });
    useSelectionStore.getState().clearSelection();
  },

  openReaderInSplit: (target) => {
    const workspace = useReaderWorkspaceStore.getState();
    if (target.kind === 'book') {
      if (workspace.tabs.length === 0) {
        workspace.openTab(target.itemId, {
          page: target.page,
          searchQuery: target.searchQuery,
        });
      } else {
        workspace.openSplitBook(target.itemId, {
          page: target.page,
          searchQuery: target.searchQuery,
        });
      }
      const nextWorkspace = useReaderWorkspaceStore.getState();
      const activeTab =
        nextWorkspace.tabs.find((t) => t.id === nextWorkspace.activeTabId) ??
        nextWorkspace.tabs[0];
      if (activeTab) {
        set({
          readerTarget: { itemId: activeTab.itemId },
          selectedItemId: null,
          coverEditorItemId: null,
          commandPaletteOpen: false,
          saveArticleDialogOpen: false,
        });
        useSelectionStore.getState().clearSelection();
      }
      return;
    }

    if (workspace.tabs.length === 0 && target.fallbackBookItemId) {
      workspace.openTab(target.fallbackBookItemId);
    }
    const afterEnsure = useReaderWorkspaceStore.getState();
    if (afterEnsure.tabs.length === 0) {
      if (target.noteId) {
        get().openNote(target.noteId);
      }
      return;
    }
    afterEnsure.openSplitNote(target.noteId ?? null);
    const activeTab =
      afterEnsure.tabs.find((t) => t.id === afterEnsure.activeTabId) ??
      afterEnsure.tabs[0];
    if (activeTab) {
      set({
        readerTarget: { itemId: activeTab.itemId },
        selectedItemId: null,
        coverEditorItemId: null,
        commandPaletteOpen: false,
        saveArticleDialogOpen: false,
      });
      useSelectionStore.getState().clearSelection();
    }
  },

  resumeReader: () => {
    const workspace = useReaderWorkspaceStore.getState();
    const activeTab =
      workspace.tabs.find((t) => t.id === workspace.activeTabId) ??
      workspace.tabs[0];
    if (!activeTab) return;
    set({
      readerTarget: { itemId: activeTab.itemId },
      selectedItemId: null,
      coverEditorItemId: null,
      commandPaletteOpen: false,
    });
    useSelectionStore.getState().clearSelection();
  },

  closeReader: () => {
    const workspace = useReaderWorkspaceStore.getState();
    if (workspace.activeTabId) {
      workspace.clearTabJump(workspace.activeTabId);
    }
    set({ readerTarget: null });
  },

  openNote: (noteId) => {
    set({
      pendingNoteId: noteId,
      selectedItemId: null,
      coverEditorItemId: null,
      readerTarget: null,
      commandPaletteOpen: false,
      saveArticleDialogOpen: false,
    });
    get().navigate('notes');
  },

  clearPendingNoteId: () => set({ pendingNoteId: null }),

  setContentSearchQuery: (contentSearchQuery) => set({ contentSearchQuery }),

  setContentSearchItemId: (contentSearchItemId) => set({ contentSearchItemId }),

  openContentSearch: (query, itemId) => {
    set((state) => ({
      contentSearchQuery:
        query !== undefined ? query : state.contentSearchQuery,
      contentSearchItemId:
        itemId !== undefined ? itemId : state.contentSearchItemId,
      commandPaletteOpen: false,
      selectedItemId: null,
      coverEditorItemId: null,
      readerTarget: null,
    }));
    get().navigate('search');
  },

  setLiveCoverSize: (liveCoverSize) => set({ liveCoverSize }),

  setLiveListCoverSize: (liveListCoverSize) => set({ liveListCoverSize }),

  requestOpenExternalUrl: (rawUrl) => {
    const trimmed = rawUrl.trim();
    if (!isSafeHttpUrl(trimmed)) return;
    set({ pendingExternalUrl: trimmed });
  },

  clearPendingExternalUrl: () => set({ pendingExternalUrl: null }),
}));
