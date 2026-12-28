import { create } from 'zustand';

export interface SelectionState {
  selectionMode: boolean;
  selectedItemIds: string[];
  lastSelectedItemId: string | null;
  setSelectionMode: (active: boolean) => void;
  toggleItemSelection: (id: string) => void;
  selectItemRange: (orderedIds: string[], targetId: string) => void;
  selectAllItems: (ids: string[]) => void;
  clearSelection: () => void;
  pruneSelection: (deletedIds: readonly string[]) => void;
}

export const useSelectionStore = create<SelectionState>((set, get) => ({
  selectionMode: false,
  selectedItemIds: [],
  lastSelectedItemId: null,

  setSelectionMode: (active) =>
    set(
      active
        ? { selectionMode: true }
        : {
            selectionMode: false,
            selectedItemIds: [],
            lastSelectedItemId: null,
          },
    ),

  toggleItemSelection: (id) =>
    set((state) => {
      const exists = state.selectedItemIds.includes(id);
      if (exists) {
        const remaining = state.selectedItemIds.filter((entry) => entry !== id);
        return {
          selectionMode: remaining.length > 0,
          selectedItemIds: remaining,
          lastSelectedItemId: remaining[remaining.length - 1] ?? null,
        };
      }
      return {
        selectionMode: true,
        selectedItemIds: [...state.selectedItemIds, id],
        lastSelectedItemId: id,
      };
    }),

  selectItemRange: (orderedIds, targetId) => {
    const { lastSelectedItemId, selectedItemIds, toggleItemSelection } = get();
    const anchorIdx = lastSelectedItemId ? orderedIds.indexOf(lastSelectedItemId) : -1;
    const targetIdx = orderedIds.indexOf(targetId);

    if (anchorIdx < 0 || targetIdx < 0) {
      toggleItemSelection(targetId);
      return;
    }

    const start = Math.min(anchorIdx, targetIdx);
    const end = Math.max(anchorIdx, targetIdx);
    const merged = new Set(selectedItemIds);
    for (let i = start; i <= end; i += 1) {
      const entry = orderedIds[i];
      if (entry) merged.add(entry);
    }

    set({
      selectionMode: true,
      selectedItemIds: Array.from(merged),
      lastSelectedItemId: targetId,
    });
  },

  selectAllItems: (ids) => {
    const unique = Array.from(new Set(ids));
    set({
      selectionMode: unique.length > 0,
      selectedItemIds: unique,
      lastSelectedItemId: unique[unique.length - 1] ?? null,
    });
  },

  clearSelection: () =>
    set({
      selectionMode: false,
      selectedItemIds: [],
      lastSelectedItemId: null,
    }),

  pruneSelection: (deletedIds) => {
    if (deletedIds.length === 0) return;
    const deletedSet = new Set(deletedIds);
    set((state) => {
      if (state.selectedItemIds.length === 0) return state;
      const remaining = state.selectedItemIds.filter((id) => !deletedSet.has(id));
      if (remaining.length === state.selectedItemIds.length) return state;
      return {
        selectionMode: remaining.length > 0 ? state.selectionMode : false,
        selectedItemIds: remaining,
        lastSelectedItemId:
          remaining.length === 0
            ? null
            : state.lastSelectedItemId && deletedSet.has(state.lastSelectedItemId)
              ? (remaining[remaining.length - 1] ?? null)
              : state.lastSelectedItemId,
      };
    });
  },
}));
