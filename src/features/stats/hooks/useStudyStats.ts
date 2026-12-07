import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { libraryKeys } from '@/features/library/hooks/useLibraryData';
import { isTauriRuntime } from '@/services/db';
import {
  computeStudyEvolutionStats,
  computeStudyOverviewStats,
  createStudySession,
  listFocusSessions,
  listPomodoroBookOptions,
} from '@/services/studySessionRepository';
import type {
  CreateStudySessionInput,
  StudyEvolutionGranularity,
  StudyStatsRange,
} from '@/types/domain';

const FOCUS_SESSIONS_QUERY_KEY = [
  ...libraryKeys.studyStatsRoot,
  'sessions',
] as const;

export function useFocusSessions(enabled: boolean) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: FOCUS_SESSIONS_QUERY_KEY,
    queryFn: listFocusSessions,
    enabled: tauriActive && enabled,
  });
}

export function useStudyOverviewStats(
  range: StudyStatsRange,
  enabled: boolean,
) {
  const sessionsQuery = useFocusSessions(enabled);
  const data = useMemo(
    () =>
      sessionsQuery.data
        ? computeStudyOverviewStats(sessionsQuery.data, range)
        : undefined,
    [sessionsQuery.data, range],
  );

  return {
    ...sessionsQuery,
    data,
  };
}

export function useStudyEvolutionStats(
  granularity: StudyEvolutionGranularity,
  enabled: boolean,
) {
  const sessionsQuery = useFocusSessions(enabled);
  const data = useMemo(
    () =>
      sessionsQuery.data
        ? computeStudyEvolutionStats(sessionsQuery.data, granularity)
        : undefined,
    [sessionsQuery.data, granularity],
  );

  return {
    ...sessionsQuery,
    data,
  };
}

export function usePomodoroBookOptions(enabled: boolean) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.pomodoroBookOptions,
    queryFn: listPomodoroBookOptions,
    enabled: tauriActive && enabled,
  });
}

export function useCreateStudySession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateStudySessionInput) => createStudySession(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: libraryKeys.studyStatsRoot,
      });
    },
  });
}
