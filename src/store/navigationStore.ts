import { create } from 'zustand';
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
  selectedItemId: string | null;
  coverEditorItemId: string | null;
  readerTarget: { itemId: string; page?: number; searchQuery?: string } | null;
  pendingNoteId: string | null;
  contentSearchQuery: string;
  contentSearchItemId: string | null;
  liveCoverSize: number | null;
  liveListCoverSize: number | null;

  navigate: (section: NavigationSection) => void;
  setActiveSection: (section: NavigationSection) => void;
  goBack: () => void;
  goForward: () => void;
  setActiveTypeFilter: (type: ItemType | 'all') => void;
  setActiveStatusFilter: (status: ItemStatus | 'all') => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSelectedItemId: (id: string | null) => void;
  setCoverEditorItemId: (id: string | null) => void;
  openReader: (itemId: string, page?: number, searchQuery?: string) => void;
  closeReader: () => void;
  openNote: (noteId: string) => void;
  clearPendingNoteId: () => void;
  setContentSearchQuery: (query: string) => void;
  setContentSearchItemId: (itemId: string | null) => void;
  openContentSearch: (query?: string, itemId?: string | null) => void;
  setLiveCoverSize: (size: number | null) => void;
  setLiveListCoverSize: (size: number | null) => void;
}

export const useNavigationStore = create<NavigationState>((set, get) => ({
  activeSection: 'all',
  history: ['all'],
  historyIndex: 0,
  activeTypeFilter: 'all',
  activeStatusFilter: 'all',
  commandPaletteOpen: false,
  selectedItemId: null,
  coverEditorItemId: null,
  readerTarget: null,
  pendingNoteId: null,
  contentSearchQuery: '',
  contentSearchItemId: null,
  liveCoverSize: null,
  liveListCoverSize: null,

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

  setSelectedItemId: (selectedItemId) =>
    set((state) => ({
      selectedItemId,
      readerTarget: selectedItemId ? null : state.readerTarget,
    })),

  setCoverEditorItemId: (coverEditorItemId) => set({ coverEditorItemId }),

  openReader: (itemId, page, searchQuery) => {
    set({
      readerTarget: { itemId, page, searchQuery },
      selectedItemId: null,
      coverEditorItemId: null,
      commandPaletteOpen: false,
    });
    useSelectionStore.getState().clearSelection();
  },

  closeReader: () => set({ readerTarget: null }),

  openNote: (noteId) => {
    set({
      pendingNoteId: noteId,
      selectedItemId: null,
      coverEditorItemId: null,
      readerTarget: null,
      commandPaletteOpen: false,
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
}));
