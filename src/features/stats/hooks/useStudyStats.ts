import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalDateKey } from '@/hooks/useLocalDateKey';
import { isTauriRuntime } from '@/ipc/client';
import { invalidateStudySessionMutation } from '@/query/invalidations';
import { queryKeys } from '@/query/keys';
import {
  createStudySession,
  getStudyEvolutionStats,
  getStudyOverviewStats,
  listPomodoroBookOptions,
} from '@/services/studySessionRepository';
import type {
  CreateStudySessionInput,
  StudyEvolutionGranularity,
  StudyStatsRange,
} from '@/types/domain';

export function useStudyOverviewStats(
  range: StudyStatsRange,
  enabled: boolean,
) {
  const tauriActive = isTauriRuntime();
  const localDate = useLocalDateKey();
  return useQuery({
    queryKey: queryKeys.studyOverview(range, localDate),
    queryFn: () => getStudyOverviewStats(range, localDate),
    enabled: tauriActive && enabled,
  });
}

export function useStudyEvolutionStats(
  granularity: StudyEvolutionGranularity,
  enabled: boolean,
) {
  const tauriActive = isTauriRuntime();
  const localDate = useLocalDateKey();
  return useQuery({
    queryKey: queryKeys.studyEvolution(granularity, localDate),
    queryFn: () => getStudyEvolutionStats(granularity, localDate),
    enabled: tauriActive && enabled,
  });
}

export function usePomodoroBookOptions(enabled: boolean) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.pomodoroBookOptions,
    queryFn: listPomodoroBookOptions,
    enabled: tauriActive && enabled,
  });
}

export function useCreateStudySession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateStudySessionInput) => createStudySession(input),
    onSuccess: () => {
      void invalidateStudySessionMutation(queryClient);
    },
  });
}
