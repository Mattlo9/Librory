import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useLocalDateKey } from '@/hooks/useLocalDateKey';
import { isTauriRuntime } from '@/ipc/client';
import { queryKeys } from '@/query/keys';
import {
  decorateActivityBuckets,
  getActivityStats,
  getReadingStats,
  getStatsDashboard,
} from '@/services/statsRepository';
import {
  decorateStudyEvolutionPayload,
  decorateStudyOverviewPayload,
} from '@/services/studySessionRepository';
import type {
  ActivityRange,
  ActivityStatsSnapshot,
  StudyEvolutionGranularity,
  StudyStatsRange,
} from '@/types/domain';

const DEFAULT_ACTIVITY_RANGE: ActivityRange = '30d';
const DEFAULT_STUDY_RANGE: StudyStatsRange = 'all';
const DEFAULT_GRANULARITY: StudyEvolutionGranularity = 'day14';
const STATS_STALE_WINDOW_MS = 5 * 60_000;

function isCacheFresh(
  queryClient: ReturnType<typeof useQueryClient>,
  queryKey: readonly unknown[],
): boolean {
  const state = queryClient.getQueryState(queryKey);
  if (!state || state.data === undefined || state.isInvalidated) {
    return false;
  }
  return Date.now() - state.dataUpdatedAt < STATS_STALE_WINDOW_MS;
}

function shouldBatchFetchStats(
  queryClient: ReturnType<typeof useQueryClient>,
  tauriActive: boolean,
  enabled: boolean,
  dateKey: string,
): boolean {
  if (!tauriActive || !enabled) return false;
  const staleCount =
    Number(!isCacheFresh(queryClient, queryKeys.readingStats)) +
    Number(
      !isCacheFresh(
        queryClient,
        queryKeys.activityStats(DEFAULT_ACTIVITY_RANGE, dateKey),
      ),
    ) +
    Number(
      !isCacheFresh(
        queryClient,
        queryKeys.studyOverview(DEFAULT_STUDY_RANGE, dateKey),
      ),
    ) +
    Number(
      !isCacheFresh(
        queryClient,
        queryKeys.studyEvolution(DEFAULT_GRANULARITY, dateKey),
      ),
    );
  return staleCount >= 2;
}

/**
 * Fetches all 4 default StatsView datasets in a single SQLite read transaction IPC
 * whenever 2+ default stats caches are missing or stale, seeding each individual cache
 * so child cards read directly from cache with zero redundant IPCs.
 */
export function useStatsDashboard(enabled: boolean): { ready: boolean } {
  const tauriActive = isTauriRuntime();
  const queryClient = useQueryClient();
  const localDate = useLocalDateKey();

  const [ready, setReady] = useState<boolean>(
    () => !shouldBatchFetchStats(queryClient, tauriActive, enabled, localDate),
  );

  useEffect(() => {
    if (!shouldBatchFetchStats(queryClient, tauriActive, enabled, localDate)) {
      setReady(true);
      return;
    }

    let cancelled = false;
    setReady(false);

    void getStatsDashboard({
      activityRange: DEFAULT_ACTIVITY_RANGE,
      studyRange: DEFAULT_STUDY_RANGE,
      granularity: DEFAULT_GRANULARITY,
      localDate,
    })
      .then((dashboard) => {
        if (cancelled) return;
        const activitySnapshot: ActivityStatsSnapshot = {
          range: dashboard.activity.range,
          buckets: decorateActivityBuckets(
            dashboard.activity.buckets,
            dashboard.activity.range,
          ),
          totals: dashboard.activity.totals,
        };
        queryClient.setQueryData(queryKeys.readingStats, dashboard.reading);
        queryClient.setQueryData(
          queryKeys.activityStats(DEFAULT_ACTIVITY_RANGE, localDate),
          activitySnapshot,
        );
        queryClient.setQueryData(
          queryKeys.studyOverview(DEFAULT_STUDY_RANGE, localDate),
          decorateStudyOverviewPayload(dashboard.study_overview, localDate),
        );
        queryClient.setQueryData(
          queryKeys.studyEvolution(DEFAULT_GRANULARITY, localDate),
          decorateStudyEvolutionPayload(dashboard.study_evolution),
        );
      })
      .catch(() => {
        // Fall back gracefully to individual card queries on error.
      })
      .finally(() => {
        if (!cancelled) {
          setReady(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, localDate, queryClient, tauriActive]);

  return { ready };
}

export function useReadingStats(enabled: boolean) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.readingStats,
    queryFn: getReadingStats,
    enabled: tauriActive && enabled,
  });
}

export function useActivityStats(range: ActivityRange, enabled: boolean) {
  const tauriActive = isTauriRuntime();
  const localDate = useLocalDateKey();
  return useQuery({
    queryKey: queryKeys.activityStats(range, localDate),
    queryFn: () => getActivityStats(range, localDate),
    enabled: tauriActive && enabled,
  });
}
