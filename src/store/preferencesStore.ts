import { create } from 'zustand';
import {
  persist,
  type PersistStorage,
  type StorageValue,
} from 'zustand/middleware';
import {
  LEGACY_POMODORO_STORAGE_KEY,
  LEGACY_UI_STORAGE_KEY,
  PREFS_STORAGE_KEY,
} from '@/lib/storageKeys';
import { createDedupLocalStorage } from '@/store/persistStorage';
import type {
  CitationFormat,
  PomodoroPhase,
  SortOption,
  ThemePreference,
  ViewMode,
} from '@/types/domain';

export const POMODORO_PHASE_MAX_MINUTES: Record<PomodoroPhase, number> = {
  focus: 240,
  short_break: 60,
  long_break: 90,
};

export interface PomodoroPreferencesPatch {
  focusMinutes?: number;
  shortBreakMinutes?: number;
  longBreakMinutes?: number;
  cyclesBeforeLongBreak?: number;
  soundEnabled?: boolean;
  autoStartNext?: boolean;
}

export interface PreferencesState {
  // Persisted UI preferences
  coverSize: number;
  listCoverSize: number;
  viewMode: ViewMode;
  sortBy: SortOption;
  citationFormat: CitationFormat;
  groupByShelf: boolean;
  theme: ThemePreference;
  sidebarOpen: boolean;
  expandedShelfIds: Record<string, boolean>;
  tagsExpanded: boolean;

  // Persisted Pomodoro preferences
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  cyclesBeforeLongBreak: number;
  soundEnabled: boolean;
  autoStartNext: boolean;
  linkedItemId: string | null;
  linkedItemTitle: string | null;

  // UI actions
  setCoverSize: (size: number) => void;
  setListCoverSize: (size: number) => void;
  setViewMode: (mode: ViewMode) => void;
  setSortBy: (sort: SortOption) => void;
  setCitationFormat: (format: CitationFormat) => void;
  setGroupByShelf: (grouped: boolean) => void;
  setTheme: (theme: ThemePreference) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleShelfExpanded: (id: string) => void;
  setShelfExpanded: (id: string, open: boolean) => void;
  pruneExpandedShelfIds: (validIds: readonly string[]) => void;
  removeExpandedShelfId: (id: string) => void;
  toggleTagsExpanded: () => void;

  // Pomodoro preference actions
  setPomodoroPreferences: (patch: PomodoroPreferencesPatch) => void;
  setLinkedBookPref: (book: { id: string; title: string } | null) => void;
  clearDeletedLinkedBook: (deletedIds: readonly string[]) => void;
  syncLinkedBookTitle: (itemId: string, title: string) => void;
}

function clampMinutes(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

type PersistedPreferences = Pick<
  PreferencesState,
  | 'coverSize'
  | 'listCoverSize'
  | 'viewMode'
  | 'sortBy'
  | 'citationFormat'
  | 'groupByShelf'
  | 'theme'
  | 'sidebarOpen'
  | 'expandedShelfIds'
  | 'tagsExpanded'
  | 'focusMinutes'
  | 'shortBreakMinutes'
  | 'longBreakMinutes'
  | 'cyclesBeforeLongBreak'
  | 'soundEnabled'
  | 'autoStartNext'
  | 'linkedItemId'
  | 'linkedItemTitle'
>;

function createMigratingPreferencesStorage(): PersistStorage<PersistedPreferences> {
  const base = createDedupLocalStorage<Record<string, unknown>>();
  return {
    getItem(name) {
      const existing = base.getItem(name) as StorageValue<Record<string, unknown>> | null;
      if (existing !== null) {
        return existing as unknown as StorageValue<PersistedPreferences>;
      }
      const legacyUi = base.getItem(
        LEGACY_UI_STORAGE_KEY,
      ) as StorageValue<Record<string, unknown>> | null;
      const legacyPomo = base.getItem(
        LEGACY_POMODORO_STORAGE_KEY,
      ) as StorageValue<Record<string, unknown>> | null;
      if (!legacyUi && !legacyPomo) {
        return null;
      }
      const uiState =
        legacyUi?.state &&
        typeof legacyUi.state === 'object' &&
        !Array.isArray(legacyUi.state)
          ? legacyUi.state
          : {};
      const pomoState =
        legacyPomo?.state &&
        typeof legacyPomo.state === 'object' &&
        !Array.isArray(legacyPomo.state)
          ? legacyPomo.state
          : {};
      return {
        state: {
          ...uiState,
          ...pomoState,
        } as unknown as PersistedPreferences,
        version: 1,
      };
    },
    setItem(name, value) {
      base.setItem(
        name,
        value as unknown as StorageValue<Record<string, unknown>>,
      );
    },
    removeItem(name) {
      base.removeItem(name);
    },
  };
}

function sanitizeExpandedShelfIds(
  rawExpanded: unknown,
): Record<string, boolean> {
  const safeExpanded: Record<string, boolean> = {};
  if (
    !rawExpanded ||
    typeof rawExpanded !== 'object' ||
    Array.isArray(rawExpanded)
  ) {
    return safeExpanded;
  }

  let count = 0;
  for (const [k, v] of Object.entries(rawExpanded as Record<string, unknown>)) {
    if (count >= 2000) break;
    if (
      k === '__proto__' ||
      k === 'constructor' ||
      k === 'prototype' ||
      k.length === 0 ||
      k.length > 80
    ) {
      continue;
    }
    if (typeof v === 'boolean') {
      safeExpanded[k] = v;
      count += 1;
    }
  }
  return safeExpanded;
}

export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set, get) => ({
      coverSize: 158,
      listCoverSize: 56,
      viewMode: 'grid',
      sortBy: 'created_desc',
      citationFormat: 'apa',
      groupByShelf: true,
      theme: 'dark',
      sidebarOpen: true,
      expandedShelfIds: {},
      tagsExpanded: true,

      focusMinutes: 25,
      shortBreakMinutes: 5,
      longBreakMinutes: 15,
      cyclesBeforeLongBreak: 4,
      soundEnabled: true,
      autoStartNext: false,
      linkedItemId: null,
      linkedItemTitle: null,

      setCoverSize: (coverSize) => {
        if (!Number.isFinite(coverSize)) return;
        const next = Math.min(240, Math.max(110, Math.round(coverSize)));
        if (next === get().coverSize) return;
        set({ coverSize: next });
      },

      setListCoverSize: (listCoverSize) => {
        if (!Number.isFinite(listCoverSize)) return;
        const next = Math.min(104, Math.max(36, Math.round(listCoverSize)));
        if (next === get().listCoverSize) return;
        set({ listCoverSize: next });
      },

      setViewMode: (viewMode) => set({ viewMode }),

      setSortBy: (sortBy) => set({ sortBy }),

      setCitationFormat: (citationFormat) => set({ citationFormat }),

      setGroupByShelf: (groupByShelf) => set({ groupByShelf }),

      setTheme: (theme) => set({ theme }),

      setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),

      toggleShelfExpanded: (id) => {
        if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') {
          return;
        }
        set((state) => ({
          expandedShelfIds: {
            ...state.expandedShelfIds,
            [id]: !(state.expandedShelfIds[id] ?? true),
          },
        }));
      },

      setShelfExpanded: (id, open) => {
        if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') {
          return;
        }
        const state = get();
        if ((state.expandedShelfIds[id] ?? true) === open) return;
        set({
          expandedShelfIds: {
            ...state.expandedShelfIds,
            [id]: open,
          },
        });
      },

      pruneExpandedShelfIds: (validIds) => {
        const current = get().expandedShelfIds;
        const keys = Object.keys(current);
        if (keys.length === 0) return;

        const validSet = new Set(validIds);
        let changed = false;
        const next: Record<string, boolean> = {};
        for (const key of keys) {
          if (validSet.has(key)) {
            next[key] = current[key]!;
          } else {
            changed = true;
          }
        }
        if (changed) {
          set({ expandedShelfIds: next });
        }
      },

      removeExpandedShelfId: (id) => {
        const current = get().expandedShelfIds;
        if (!Object.hasOwn(current, id)) return;
        const next = { ...current };
        delete next[id];
        set({ expandedShelfIds: next });
      },

      toggleTagsExpanded: () =>
        set((state) => ({ tagsExpanded: !state.tagsExpanded })),

      setPomodoroPreferences: (patch) => {
        const state = get();
        set({
          focusMinutes:
            patch.focusMinutes !== undefined
              ? clampMinutes(
                  patch.focusMinutes,
                  1,
                  POMODORO_PHASE_MAX_MINUTES.focus,
                )
              : state.focusMinutes,
          shortBreakMinutes:
            patch.shortBreakMinutes !== undefined
              ? clampMinutes(
                  patch.shortBreakMinutes,
                  1,
                  POMODORO_PHASE_MAX_MINUTES.short_break,
                )
              : state.shortBreakMinutes,
          longBreakMinutes:
            patch.longBreakMinutes !== undefined
              ? clampMinutes(
                  patch.longBreakMinutes,
                  1,
                  POMODORO_PHASE_MAX_MINUTES.long_break,
                )
              : state.longBreakMinutes,
          cyclesBeforeLongBreak:
            patch.cyclesBeforeLongBreak !== undefined
              ? clampMinutes(patch.cyclesBeforeLongBreak, 2, 8)
              : state.cyclesBeforeLongBreak,
          soundEnabled: patch.soundEnabled ?? state.soundEnabled,
          autoStartNext: patch.autoStartNext ?? state.autoStartNext,
        });
      },

      setLinkedBookPref: (book) => {
        const id =
          book && typeof book.id === 'string' && book.id.length <= 80
            ? book.id
            : null;
        const title =
          id && book && typeof book.title === 'string'
            ? book.title.slice(0, 512)
            : null;
        set({
          linkedItemId: id,
          linkedItemTitle: title,
        });
      },

      clearDeletedLinkedBook: (deletedIds) => {
        if (deletedIds.length === 0) return;
        const state = get();
        if (state.linkedItemId && deletedIds.includes(state.linkedItemId)) {
          set({ linkedItemId: null, linkedItemTitle: null });
        }
      },

      syncLinkedBookTitle: (itemId, title) => {
        const state = get();
        if (state.linkedItemId === itemId && state.linkedItemTitle !== title) {
          set({ linkedItemTitle: title.slice(0, 512) });
        }
      },
    }),
    {
      name: PREFS_STORAGE_KEY,
      version: 1,
      storage: createMigratingPreferencesStorage(),
      partialize: (state) => ({
        coverSize: state.coverSize,
        listCoverSize: state.listCoverSize,
        viewMode: state.viewMode,
        sortBy: state.sortBy,
        citationFormat: state.citationFormat,
        groupByShelf: state.groupByShelf,
        theme: state.theme,
        sidebarOpen: state.sidebarOpen,
        expandedShelfIds: state.expandedShelfIds,
        tagsExpanded: state.tagsExpanded,
        focusMinutes: state.focusMinutes,
        shortBreakMinutes: state.shortBreakMinutes,
        longBreakMinutes: state.longBreakMinutes,
        cyclesBeforeLongBreak: state.cyclesBeforeLongBreak,
        soundEnabled: state.soundEnabled,
        autoStartNext: state.autoStartNext,
        linkedItemId: state.linkedItemId,
        linkedItemTitle: state.linkedItemTitle,
      }),
      merge: (persistedState, currentState) => {
        if (!persistedState || typeof persistedState !== 'object') {
          return currentState;
        }
        const raw = persistedState as Record<string, unknown>;
        const coverSize =
          typeof raw.coverSize === 'number' && Number.isFinite(raw.coverSize)
            ? Math.min(240, Math.max(110, Math.round(raw.coverSize)))
            : currentState.coverSize;
        const listCoverSize =
          typeof raw.listCoverSize === 'number' &&
          Number.isFinite(raw.listCoverSize)
            ? Math.min(104, Math.max(36, Math.round(raw.listCoverSize)))
            : currentState.listCoverSize;
        const viewMode: ViewMode =
          raw.viewMode === 'grid' || raw.viewMode === 'list'
            ? raw.viewMode
            : currentState.viewMode;
        const sortBy: SortOption =
          raw.sortBy === 'created_desc' ||
          raw.sortBy === 'title_asc' ||
          raw.sortBy === 'author_asc' ||
          raw.sortBy === 'rating_desc' ||
          raw.sortBy === 'year_desc'
            ? raw.sortBy
            : currentState.sortBy;
        const citationFormat: CitationFormat =
          raw.citationFormat === 'apa' ||
          raw.citationFormat === 'mla' ||
          raw.citationFormat === 'bibtex'
            ? raw.citationFormat
            : currentState.citationFormat;
        const groupByShelf =
          typeof raw.groupByShelf === 'boolean'
            ? raw.groupByShelf
            : currentState.groupByShelf;
        const theme: ThemePreference =
          raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system'
            ? raw.theme
            : currentState.theme;
        const sidebarOpen =
          typeof raw.sidebarOpen === 'boolean'
            ? raw.sidebarOpen
            : currentState.sidebarOpen;
        const tagsExpanded =
          typeof raw.tagsExpanded === 'boolean'
            ? raw.tagsExpanded
            : currentState.tagsExpanded;
        const expandedShelfIds = sanitizeExpandedShelfIds(raw.expandedShelfIds);

        const focusMinutes =
          typeof raw.focusMinutes === 'number'
            ? clampMinutes(
                raw.focusMinutes,
                1,
                POMODORO_PHASE_MAX_MINUTES.focus,
              )
            : currentState.focusMinutes;
        const shortBreakMinutes =
          typeof raw.shortBreakMinutes === 'number'
            ? clampMinutes(
                raw.shortBreakMinutes,
                1,
                POMODORO_PHASE_MAX_MINUTES.short_break,
              )
            : currentState.shortBreakMinutes;
        const longBreakMinutes =
          typeof raw.longBreakMinutes === 'number'
            ? clampMinutes(
                raw.longBreakMinutes,
                1,
                POMODORO_PHASE_MAX_MINUTES.long_break,
              )
            : currentState.longBreakMinutes;
        const cyclesBeforeLongBreak =
          typeof raw.cyclesBeforeLongBreak === 'number'
            ? clampMinutes(raw.cyclesBeforeLongBreak, 2, 8)
            : currentState.cyclesBeforeLongBreak;
        const soundEnabled =
          typeof raw.soundEnabled === 'boolean'
            ? raw.soundEnabled
            : currentState.soundEnabled;
        const autoStartNext =
          typeof raw.autoStartNext === 'boolean'
            ? raw.autoStartNext
            : currentState.autoStartNext;
        const linkedItemId =
          typeof raw.linkedItemId === 'string' && raw.linkedItemId.length <= 80
            ? raw.linkedItemId
            : null;
        const linkedItemTitle =
          linkedItemId && typeof raw.linkedItemTitle === 'string'
            ? raw.linkedItemTitle.slice(0, 512)
            : null;

        return {
          ...currentState,
          coverSize,
          listCoverSize,
          viewMode,
          sortBy,
          citationFormat,
          groupByShelf,
          theme,
          sidebarOpen,
          expandedShelfIds,
          tagsExpanded,
          focusMinutes,
          shortBreakMinutes,
          longBreakMinutes,
          cyclesBeforeLongBreak,
          soundEnabled,
          autoStartNext,
          linkedItemId,
          linkedItemTitle,
        };
      },
    },
  ),
);
