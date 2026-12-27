import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { READER_WORKSPACE_STORAGE_KEY } from '@/lib/storageKeys';
import { isSafeItemId } from '@/lib/validation';
import { createDedupLocalStorage } from '@/store/persistStorage';
import { FILE_FORMATS, type FileFormat } from '@/types/domain';

export const MAX_READER_TABS = 20;
export const MIN_SPLIT_RATIO = 0.25;
export const MAX_SPLIT_RATIO = 0.75;
export const DEFAULT_SPLIT_RATIO = 0.5;
const MAX_TAB_TITLE_LENGTH = 240;

export interface ReaderDocumentTab {
  id: string;
  itemId: string;
  title?: string;
  fileFormat?: FileFormat;
  page?: number;
  searchQuery?: string;
  jumpNonce: number;
}

export type ReaderSplitPaneTarget =
  | {
      kind: 'book';
      itemId: string;
      page?: number;
      searchQuery?: string;
      jumpNonce: number;
    }
  | {
      kind: 'note';
      noteId: string | null;
    };

export interface SplitNoteQuoteInsert {
  id: number;
  quote: string;
  pageNumber: number;
  unitLabel: 'pág.' | 'cap.';
  itemTitle: string;
}

export type ReaderFocusedPane = 'primary' | 'secondary';

interface OpenTargetOptions {
  page?: number;
  searchQuery?: string;
  title?: string;
  fileFormat?: FileFormat;
}

export interface ReaderWorkspaceState {
  tabs: ReaderDocumentTab[];
  activeTabId: string | null;
  splitOpen: boolean;
  splitPane: ReaderSplitPaneTarget | null;
  splitRatio: number;
  focusedPane: ReaderFocusedPane;
  pendingSplitNoteQuote: SplitNoteQuoteInsert | null;

  openTab: (itemId: string, options?: OpenTargetOptions) => ReaderDocumentTab;
  updateTabMeta: (
    tabId: string,
    meta: { title?: string; fileFormat?: FileFormat },
  ) => void;
  clearTabJump: (tabId: string) => void;
  setActiveTab: (tabId: string) => void;
  cycleTab: (direction: 1 | -1) => void;
  closeTab: (tabId: string) => ReaderDocumentTab | null;
  openSplitBook: (itemId: string, options?: OpenTargetOptions) => void;
  openSplitNote: (noteId?: string | null) => void;
  closeSplit: () => void;
  toggleSplit: () => void;
  swapPanes: () => void;
  setSplitRatio: (ratio: number) => void;
  setFocusedPane: (pane: ReaderFocusedPane) => void;
  sendQuoteToSplitNote: (payload: Omit<SplitNoteQuoteInsert, 'id'>) => void;
  consumeSplitNoteQuote: () => void;
  pruneDeletedItems: (deletedIds: readonly string[]) => void;
  pruneDeletedNote: (noteId: string) => void;
  resetWorkspace: () => void;
}

type PersistedWorkspace = Pick<
  ReaderWorkspaceState,
  'tabs' | 'activeTabId' | 'splitOpen' | 'splitPane' | 'splitRatio'
>;

let nextTabSeq = 1;
let nextQuoteSeq = 1;

function makeTabId(itemId: string): string {
  const safeId = itemId.slice(0, 64);
  return `tab:${safeId}:${nextTabSeq++}:${Date.now().toString(36)}`;
}

function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  return Math.min(
    MAX_SPLIT_RATIO,
    Math.max(MIN_SPLIT_RATIO, Math.round(ratio * 1000) / 1000),
  );
}

function sanitizePositivePage(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const floored = Math.floor(raw);
  return floored > 0 ? floored : undefined;
}

function sanitizeItemId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!isSafeItemId(trimmed)) return null;
  return trimmed;
}

function sanitizeTabTitle(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.length > MAX_TAB_TITLE_LENGTH
    ? trimmed.slice(0, MAX_TAB_TITLE_LENGTH)
    : trimmed;
}

function sanitizeTabFormat(raw: unknown): FileFormat | undefined {
  if (typeof raw !== 'string') return undefined;
  return (FILE_FORMATS as readonly string[]).includes(raw)
    ? (raw as FileFormat)
    : undefined;
}

function sanitizePersistedTabs(rawTabs: unknown): ReaderDocumentTab[] {
  if (!Array.isArray(rawTabs)) return [];
  const seenItems = new Set<string>();
  const out: ReaderDocumentTab[] = [];
  for (const entry of rawTabs) {
    if (out.length >= MAX_READER_TABS) break;
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const itemId = sanitizeItemId(rec.itemId);
    if (!itemId || seenItems.has(itemId)) continue;
    seenItems.add(itemId);
    const id =
      typeof rec.id === 'string' && rec.id.length > 0 && rec.id.length <= 160
        ? rec.id
        : `tab:${itemId}`;
    const page = sanitizePositivePage(rec.page);
    const title = sanitizeTabTitle(rec.title);
    const fileFormat = sanitizeTabFormat(rec.fileFormat);
    const jumpNonce =
      typeof rec.jumpNonce === 'number' &&
      Number.isFinite(rec.jumpNonce) &&
      rec.jumpNonce >= 0
        ? Math.floor(rec.jumpNonce)
        : 0;
    out.push({
      id,
      itemId,
      ...(title !== undefined ? { title } : {}),
      ...(fileFormat !== undefined ? { fileFormat } : {}),
      ...(page !== undefined ? { page } : {}),
      jumpNonce,
    });
  }
  return out;
}

function sanitizePersistedSplitPane(
  rawPane: unknown,
): ReaderSplitPaneTarget | null {
  if (!rawPane || typeof rawPane !== 'object') return null;
  const rec = rawPane as Record<string, unknown>;
  if (rec.kind === 'book') {
    const itemId = sanitizeItemId(rec.itemId);
    if (!itemId) return null;
    const page = sanitizePositivePage(rec.page);
    const jumpNonce =
      typeof rec.jumpNonce === 'number' &&
      Number.isFinite(rec.jumpNonce) &&
      rec.jumpNonce >= 0
        ? Math.floor(rec.jumpNonce)
        : 0;
    return {
      kind: 'book',
      itemId,
      ...(page !== undefined ? { page } : {}),
      jumpNonce,
    };
  }
  if (rec.kind === 'note') {
    const noteId = sanitizeItemId(rec.noteId);
    return { kind: 'note', noteId };
  }
  return null;
}

export const useReaderWorkspaceStore = create<ReaderWorkspaceState>()(
  persist(
    (set, get) => ({
      tabs: [],
      activeTabId: null,
      splitOpen: false,
      splitPane: null,
      splitRatio: DEFAULT_SPLIT_RATIO,
      focusedPane: 'primary',
      pendingSplitNoteQuote: null,

      openTab: (itemId, options) => {
        const cleanItemId = sanitizeItemId(itemId) ?? itemId;
        const page = sanitizePositivePage(options?.page);
        const searchQuery = options?.searchQuery?.trim() || undefined;
        const title = sanitizeTabTitle(options?.title);
        const fileFormat = sanitizeTabFormat(options?.fileFormat);
        const { tabs } = get();
        const existing = tabs.find((tab) => tab.itemId === cleanItemId);

        if (existing) {
          const hasExplicitJump = page !== undefined || searchQuery !== undefined;
          const nextTitle = title ?? existing.title;
          const nextFormat = fileFormat ?? existing.fileFormat;
          const updated: ReaderDocumentTab = hasExplicitJump
            ? {
                ...existing,
                ...(nextTitle !== undefined ? { title: nextTitle } : {}),
                ...(nextFormat !== undefined ? { fileFormat: nextFormat } : {}),
                page: page ?? existing.page,
                searchQuery,
                jumpNonce: existing.jumpNonce + 1,
              }
            : {
                ...existing,
                ...(nextTitle !== undefined ? { title: nextTitle } : {}),
                ...(nextFormat !== undefined ? { fileFormat: nextFormat } : {}),
                page: undefined,
                searchQuery: undefined,
              };
          const nextTabs = tabs.map((tab) =>
            tab.id === existing.id ? updated : tab,
          );
          set({
            tabs: nextTabs,
            activeTabId: updated.id,
            focusedPane: 'primary',
          });
          return updated;
        }

        const newTab: ReaderDocumentTab = {
          id: makeTabId(cleanItemId),
          itemId: cleanItemId,
          ...(title !== undefined ? { title } : {}),
          ...(fileFormat !== undefined ? { fileFormat } : {}),
          ...(page !== undefined ? { page } : {}),
          ...(searchQuery !== undefined ? { searchQuery } : {}),
          jumpNonce: 1,
        };

        let nextTabs = [...tabs, newTab];
        if (nextTabs.length > MAX_READER_TABS) {
          const activeId = get().activeTabId;
          const dropIdx = nextTabs.findIndex(
            (t) => t.id !== activeId && t.id !== newTab.id,
          );
          if (dropIdx >= 0) {
            nextTabs = [
              ...nextTabs.slice(0, dropIdx),
              ...nextTabs.slice(dropIdx + 1),
            ];
          } else {
            nextTabs = nextTabs.slice(nextTabs.length - MAX_READER_TABS);
          }
        }

        set({
          tabs: nextTabs,
          activeTabId: newTab.id,
          focusedPane: 'primary',
        });
        return newTab;
      },

      updateTabMeta: (tabId, meta) => {
        const { tabs } = get();
        const target = tabs.find((t) => t.id === tabId);
        if (!target) return;
        const nextTitle =
          meta.title !== undefined ? sanitizeTabTitle(meta.title) : target.title;
        const nextFormat =
          meta.fileFormat !== undefined
            ? sanitizeTabFormat(meta.fileFormat)
            : target.fileFormat;
        if (target.title === nextTitle && target.fileFormat === nextFormat) {
          return;
        }
        set({
          tabs: tabs.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  ...(nextTitle !== undefined ? { title: nextTitle } : {}),
                  ...(nextFormat !== undefined
                    ? { fileFormat: nextFormat }
                    : {}),
                }
              : t,
          ),
        });
      },

      clearTabJump: (tabId) => {
        const { tabs } = get();
        const target = tabs.find((t) => t.id === tabId);
        if (!target || (target.page === undefined && target.searchQuery === undefined)) {
          return;
        }
        set({
          tabs: tabs.map((t) =>
            t.id === tabId ? { ...t, page: undefined, searchQuery: undefined } : t,
          ),
        });
      },

      setActiveTab: (tabId) => {
        const { tabs, activeTabId } = get();
        const target = tabs.find((t) => t.id === tabId);
        if (!target) return;
        const nextTabs =
          activeTabId && activeTabId !== target.id
            ? tabs.map((t) =>
                t.id === activeTabId
                  ? { ...t, page: undefined, searchQuery: undefined }
                  : t,
              )
            : tabs;
        set({
          tabs: nextTabs,
          activeTabId: target.id,
          focusedPane: 'primary',
        });
      },

      cycleTab: (direction) => {
        const { tabs, activeTabId } = get();
        if (tabs.length < 2) return;
        const currentIdx = tabs.findIndex((t) => t.id === activeTabId);
        const startIdx = Math.max(currentIdx, 0);
        const nextIdx = (startIdx + direction + tabs.length) % tabs.length;
        const nextTab = tabs[nextIdx];
        if (!nextTab) return;
        const nextTabs =
          activeTabId && activeTabId !== nextTab.id
            ? tabs.map((t) =>
                t.id === activeTabId
                  ? { ...t, page: undefined, searchQuery: undefined }
                  : t,
              )
            : tabs;
        set({
          tabs: nextTabs,
          activeTabId: nextTab.id,
          focusedPane: 'primary',
        });
      },

      closeTab: (tabId) => {
        const { tabs, activeTabId } = get();
        const idx = tabs.findIndex((t) => t.id === tabId);
        if (idx < 0) {
          return tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;
        }
        const nextTabs = tabs.filter((t) => t.id !== tabId);
        if (nextTabs.length === 0) {
          set({
            tabs: [],
            activeTabId: null,
            splitOpen: false,
            focusedPane: 'primary',
            pendingSplitNoteQuote: null,
          });
          return null;
        }

        const fallbackIdx = Math.min(idx, nextTabs.length - 1);
        const nextActiveTab =
          activeTabId === tabId
            ? (nextTabs[fallbackIdx] ?? nextTabs[0])
            : (nextTabs.find((t) => t.id === activeTabId) ?? nextTabs[0]);
        if (!nextActiveTab) {
          return null;
        }

        set({
          tabs: nextTabs,
          activeTabId: nextActiveTab.id,
          focusedPane: 'primary',
        });
        return nextActiveTab;
      },

      openSplitBook: (itemId, options) => {
        const cleanItemId = sanitizeItemId(itemId) ?? itemId;
        const page = sanitizePositivePage(options?.page);
        const searchQuery = options?.searchQuery?.trim() || undefined;
        const prev = get().splitPane;
        const nextNonce = prev && prev.kind === 'book' ? prev.jumpNonce + 1 : 1;
        set({
          splitOpen: true,
          splitPane: {
            kind: 'book',
            itemId: cleanItemId,
            ...(page !== undefined ? { page } : {}),
            ...(searchQuery !== undefined ? { searchQuery } : {}),
            jumpNonce: nextNonce,
          },
          focusedPane: 'secondary',
        });
      },

      openSplitNote: (noteId = null) => {
        const cleanNoteId = sanitizeItemId(noteId);
        set((state) => ({
          splitOpen: true,
          splitPane: {
            kind: 'note',
            noteId:
              noteId !== undefined
                ? cleanNoteId
                : state.splitPane?.kind === 'note'
                  ? state.splitPane.noteId
                  : null,
          },
          focusedPane: 'secondary',
        }));
      },

      closeSplit: () => {
        set({
          splitOpen: false,
          focusedPane: 'primary',
        });
      },

      toggleSplit: () => {
        const { splitOpen, splitPane, tabs, activeTabId } = get();
        if (splitOpen) {
          set({ splitOpen: false, focusedPane: 'primary' });
          return;
        }
        if (splitPane) {
          set({ splitOpen: true, focusedPane: 'secondary' });
          return;
        }
        const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
        if (activeTab) {
          set({
            splitOpen: true,
            splitPane: {
              kind: 'note',
              noteId: null,
            },
            focusedPane: 'secondary',
          });
        }
      },

      swapPanes: () => {
        const { splitOpen, splitPane, tabs, activeTabId } = get();
        if (!splitOpen || !splitPane || splitPane.kind !== 'book') return;
        const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
        if (!activeTab) return;
        if (activeTab.itemId === splitPane.itemId) return;

        // If the secondary book already lives in another tab, switch primary to it and put the old primary in secondary.
        const existingSecondaryTab = tabs.find(
          (t) => t.itemId === splitPane.itemId,
        );
        if (existingSecondaryTab) {
          set({
            activeTabId: existingSecondaryTab.id,
            splitPane: {
              kind: 'book',
              itemId: activeTab.itemId,
              ...(activeTab.page !== undefined ? { page: activeTab.page } : {}),
              jumpNonce: splitPane.jumpNonce + 1,
            },
          });
          return;
        }

        const nextTabs = tabs.map((t) =>
          t.id === activeTab.id
            ? {
                ...t,
                itemId: splitPane.itemId,
                title: undefined,
                fileFormat: undefined,
                page: splitPane.page,
                searchQuery: splitPane.searchQuery,
                jumpNonce: t.jumpNonce + 1,
              }
            : t,
        );
        set({
          tabs: nextTabs,
          splitPane: {
            kind: 'book',
            itemId: activeTab.itemId,
            ...(activeTab.page !== undefined ? { page: activeTab.page } : {}),
            jumpNonce: splitPane.jumpNonce + 1,
          },
        });
      },

      setSplitRatio: (ratio) => {
        const next = clampSplitRatio(ratio);
        if (next === get().splitRatio) return;
        set({ splitRatio: next });
      },

      setFocusedPane: (focusedPane) => {
        if (focusedPane === get().focusedPane) return;
        set({ focusedPane });
      },

      sendQuoteToSplitNote: (payload) => {
        set({
          splitOpen: true,
          pendingSplitNoteQuote: {
            ...payload,
            id: nextQuoteSeq++,
          },
        });
      },

      consumeSplitNoteQuote: () => {
        if (get().pendingSplitNoteQuote !== null) {
          set({ pendingSplitNoteQuote: null });
        }
      },

      pruneDeletedItems: (deletedIds) => {
        if (deletedIds.length === 0) return;
        const deletedSet = new Set(deletedIds);
        const { tabs, activeTabId, splitPane, splitOpen, focusedPane } = get();

        const nextTabs = tabs.filter((tab) => !deletedSet.has(tab.itemId));
        const tabsChanged = nextTabs.length !== tabs.length;
        const nextSplitPane =
          splitPane?.kind === 'book' && deletedSet.has(splitPane.itemId)
            ? null
            : splitPane;
        const splitChanged = nextSplitPane !== splitPane;

        if (!tabsChanged && !splitChanged) return;

        let nextActiveTabId = activeTabId;
        if (nextTabs.length === 0) {
          nextActiveTabId = null;
        } else if (!nextTabs.some((t) => t.id === activeTabId)) {
          nextActiveTabId = nextTabs[0]?.id ?? null;
        }

        const nextSplitOpen =
          nextTabs.length === 0 || nextSplitPane === null ? false : splitOpen;
        set({
          tabs: nextTabs,
          activeTabId: nextActiveTabId,
          splitPane: nextSplitPane,
          splitOpen: nextSplitOpen,
          focusedPane: nextSplitOpen ? focusedPane : 'primary',
        });
      },

      pruneDeletedNote: (noteId) => {
        const { splitPane } = get();
        if (splitPane?.kind === 'note' && splitPane.noteId === noteId) {
          set({
            splitPane: { kind: 'note', noteId: null },
          });
        }
      },

      resetWorkspace: () => {
        set({
          tabs: [],
          activeTabId: null,
          splitOpen: false,
          splitPane: null,
          splitRatio: DEFAULT_SPLIT_RATIO,
          focusedPane: 'primary',
          pendingSplitNoteQuote: null,
        });
      },
    }),
    {
      name: READER_WORKSPACE_STORAGE_KEY,
      version: 1,
      storage: createDedupLocalStorage<PersistedWorkspace>(),
      partialize: (state) => ({
        tabs: state.tabs.map(({ id, itemId, title, fileFormat, jumpNonce }) => ({
          id,
          itemId,
          ...(title !== undefined ? { title } : {}),
          ...(fileFormat !== undefined ? { fileFormat } : {}),
          jumpNonce,
        })),
        activeTabId: state.activeTabId,
        splitOpen: state.splitOpen,
        splitPane:
          state.splitPane?.kind === 'book'
            ? {
                kind: 'book' as const,
                itemId: state.splitPane.itemId,
                ...(state.splitPane.page !== undefined
                  ? { page: state.splitPane.page }
                  : {}),
                jumpNonce: state.splitPane.jumpNonce,
              }
            : state.splitPane?.kind === 'note'
              ? { kind: 'note' as const, noteId: state.splitPane.noteId }
              : null,
        splitRatio: state.splitRatio,
      }),
      merge: (persistedState, currentState) => {
        if (!persistedState || typeof persistedState !== 'object') {
          return currentState;
        }
        const raw = persistedState as Record<string, unknown>;
        const tabs = sanitizePersistedTabs(raw.tabs);
        const rawActiveId =
          typeof raw.activeTabId === 'string' ? raw.activeTabId : null;
        const activeTabId =
          rawActiveId && tabs.some((t) => t.id === rawActiveId)
            ? rawActiveId
            : (tabs[0]?.id ?? null);
        const splitPane = sanitizePersistedSplitPane(raw.splitPane);
        const splitOpen =
          typeof raw.splitOpen === 'boolean' &&
          raw.splitOpen &&
          tabs.length > 0 &&
          splitPane !== null;
        const splitRatio =
          typeof raw.splitRatio === 'number'
            ? clampSplitRatio(raw.splitRatio)
            : DEFAULT_SPLIT_RATIO;

        return {
          ...currentState,
          tabs,
          activeTabId,
          splitOpen,
          splitPane,
          splitRatio,
          focusedPane: 'primary',
          pendingSplitNoteQuote: null,
        };
      },
    },
  ),
);
