import { create } from 'zustand';
import {
  dismissIndexingNotice,
  getIndexingSnapshot,
  type IndexingProgressSnapshot,
  subscribeIndexingState,
} from '@/services/bookIndexingService';

export interface IndexingState extends IndexingProgressSnapshot {
  dismissNotice: () => void;
}

export const useIndexingStore = create<IndexingState>(() => ({
  ...getIndexingSnapshot(),
  dismissNotice: () => dismissIndexingNotice(),
}));

subscribeIndexingState((next) => {
  useIndexingStore.setState(next);
});
