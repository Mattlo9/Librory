import { create } from 'zustand';

export interface IndexingState {
  isRunning: boolean;
  isPaused: boolean;
  pausedForReader: boolean;
  currentItemId: string | null;
  currentItemTitle: string;
  currentUnit: number;
  totalUnits: number;
  completedInBatch: number;
  totalInBatch: number;
  queuedCount: number;
  failedInBatch: number;
  lastCompletedAt: number | null;
  lastError: string | null;
  noticeDismissed: boolean;
  setProgressState: (patch: Partial<Omit<IndexingState, 'setProgressState' | 'dismissNotice'>>) => void;
  dismissNotice: () => void;
}

export const useIndexingStore = create<IndexingState>((set) => ({
  isRunning: false,
  isPaused: false,
  pausedForReader: false,
  currentItemId: null,
  currentItemTitle: '',
  currentUnit: 0,
  totalUnits: 0,
  completedInBatch: 0,
  totalInBatch: 0,
  queuedCount: 0,
  failedInBatch: 0,
  lastCompletedAt: null,
  lastError: null,
  noticeDismissed: false,
  setProgressState: (patch) => set((state) => ({ ...state, ...patch })),
  dismissNotice: () => set({ noticeDismissed: true }),
}));
