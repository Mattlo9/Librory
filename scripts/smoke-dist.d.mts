export const DEFAULT_DIST_BUDGETS: {
  maxEntryJsBytes: number;
  maxEntryCssBytes: number;
  maxInitialJsBytes: number;
};

export interface DistSummary {
  resolvedDist: string;
  mode: string;
  assetCount: number;
  totalBytes: number;
  entryJsBytes: number;
  entryCssBytes: number;
  initialJsBytes: number;
  fontPreloadCount: number;
  wasmNames: string[];
  workerNames: string[];
}

export function verifyDistBundle(
  distDir?: string,
  mode?: 'generic' | 'windows' | 'unix',
  budgets?: Partial<typeof DEFAULT_DIST_BUDGETS>,
): DistSummary;
