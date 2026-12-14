import { useQuery } from '@tanstack/react-query';
import { useLocalDateKey } from '@/hooks/useLocalDateKey';
import { isTauriRuntime } from '@/ipc/client';
import { queryKeys } from '@/query/keys';
import { getActivityStats, getReadingStats } from '@/services/statsRepository';
import type { ActivityRange } from '@/types/domain';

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
