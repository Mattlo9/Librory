import { invokeCommand } from '@/ipc/client';
import { formatLocalDateKey, parseLocalDateKey } from '@/lib/date';
import type {
  CreateStudySessionInput,
  PomodoroBookOption,
  StudyEvolutionBucket,
  StudyEvolutionBucketRaw,
  StudyEvolutionGranularity,
  StudyEvolutionSqlPayload,
  StudyEvolutionStats,
  StudyOverviewSqlPayload,
  StudyOverviewStats,
  StudySession,
  StudyStatsRange,
} from '@/types/domain';

export { formatLocalDateKey, parseLocalDateKey };

const SHORT_DAY_MONTH_FMT = new Intl.DateTimeFormat('es', {
  day: 'numeric',
  month: 'short',
});
const FULL_DAY_FMT = new Intl.DateTimeFormat('es', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const SHORT_MONTH_FMT = new Intl.DateTimeFormat('es', {
  month: 'short',
});
const FULL_MONTH_FMT = new Intl.DateTimeFormat('es', {
  month: 'long',
  year: 'numeric',
});

function addLocalDays(date: Date, deltaDays: number): Date {
  const copy = new Date(date.getTime());
  copy.setDate(copy.getDate() + deltaDays);
  return copy;
}

function cleanFormattedDate(fmt: Intl.DateTimeFormat, date: Date): string {
  return fmt.format(date).replace(/\./g, '').trim();
}

function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Maps daily focus seconds into GitHub-style intensity tiers 0..4 for UI rendering & tests.
 */
export function computeHeatmapIntensity(
  focusSeconds: number,
): 0 | 1 | 2 | 3 | 4 {
  if (focusSeconds <= 0) return 0;
  if (focusSeconds < 15 * 60) return 1;
  if (focusSeconds < 45 * 60) return 2;
  if (focusSeconds < 90 * 60) return 3;
  return 4;
}

function computeRangeStartDate(
  range: StudyStatsRange,
  localDate: string,
): string | null {
  if (range === 'all') return null;
  const parsed = parseLocalDateKey(localDate) ?? new Date();
  const offset = range === '7d' ? -6 : -29;
  return formatLocalDateKey(addLocalDays(parsed, offset));
}

function formatEvolutionBucketLabels(
  key: string,
  granularity: StudyEvolutionGranularity,
): { label: string; fullLabel: string } {
  if (granularity === 'year') {
    return {
      label: key,
      fullLabel: `Año ${key}`,
    };
  }

  if (granularity === 'month12') {
    const parsed = parseLocalDateKey(`${key}-01`);
    if (!parsed) return { label: key, fullLabel: key };
    return {
      label: capitalizeFirst(cleanFormattedDate(SHORT_MONTH_FMT, parsed)),
      fullLabel: capitalizeFirst(FULL_MONTH_FMT.format(parsed)),
    };
  }

  const parsed = parseLocalDateKey(key);
  if (!parsed) return { label: key, fullLabel: key };

  if (granularity === 'week12') {
    const sunday = addLocalDays(parsed, 6);
    const shortStart = cleanFormattedDate(SHORT_DAY_MONTH_FMT, parsed);
    const shortEnd = cleanFormattedDate(SHORT_DAY_MONTH_FMT, sunday);
    return {
      label: shortStart,
      fullLabel: `Semana del ${shortStart} al ${shortEnd}`,
    };
  }

  return {
    label: cleanFormattedDate(SHORT_DAY_MONTH_FMT, parsed),
    fullLabel: capitalizeFirst(cleanFormattedDate(FULL_DAY_FMT, parsed)),
  };
}

export function decorateEvolutionBucket(
  raw: StudyEvolutionBucketRaw,
  granularity: StudyEvolutionGranularity,
): StudyEvolutionBucket {
  const { label, fullLabel } = formatEvolutionBucketLabels(raw.key, granularity);
  return {
    key: raw.key,
    label,
    fullLabel,
    focusSeconds: raw.focusSeconds,
    cumulativeSeconds: raw.cumulativeSeconds,
    sessions: raw.sessions,
    isCurrentPeriod: raw.isCurrentPeriod,
  };
}

export async function createStudySession(
  input: CreateStudySessionInput,
): Promise<StudySession> {
  if (!Number.isFinite(input.duration_seconds) || input.duration_seconds <= 0) {
    throw new Error('La duración de la sesión de estudio debe ser positiva.');
  }
  return invokeCommand('db_create_study_session', { input });
}

export async function listPomodoroBookOptions(): Promise<PomodoroBookOption[]> {
  return invokeCommand('db_list_pomodoro_book_options');
}

export function decorateStudyOverviewPayload(
  payload: StudyOverviewSqlPayload,
  localDate: string,
): StudyOverviewStats {
  return {
    ...payload,
    rangeStartDate: computeRangeStartDate(payload.range, localDate),
  };
}

export function decorateStudyEvolutionPayload(
  payload: StudyEvolutionSqlPayload,
): StudyEvolutionStats {
  return {
    granularity: payload.granularity,
    summaries: payload.summaries,
    buckets: payload.buckets.map((bucket) =>
      decorateEvolutionBucket(bucket, payload.granularity),
    ),
    periodTotalSeconds: payload.periodTotalSeconds,
    periodSessions: payload.periodSessions,
    averageBucketSeconds: payload.averageBucketSeconds,
    averageActiveBucketSeconds: payload.averageActiveBucketSeconds,
    bestBucket: payload.bestBucket
      ? decorateEvolutionBucket(payload.bestBucket, payload.granularity)
      : null,
    bookBreakdown: payload.bookBreakdown,
  };
}

export async function getStudyOverviewStats(
  range: StudyStatsRange,
  localDate = formatLocalDateKey(new Date()),
): Promise<StudyOverviewStats> {
  const payload = await invokeCommand('db_get_study_overview_stats', {
    range,
    localDate,
  });
  return decorateStudyOverviewPayload(payload, localDate);
}

export async function getStudyEvolutionStats(
  granularity: StudyEvolutionGranularity,
  localDate = formatLocalDateKey(new Date()),
): Promise<StudyEvolutionStats> {
  const payload = await invokeCommand('db_get_study_evolution_stats', {
    granularity,
    localDate,
  });
  return decorateStudyEvolutionPayload(payload);
}
