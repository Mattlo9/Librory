import { invokeCommand } from '@/ipc/client';
import { formatLocalDateKey, parseLocalDateKey } from '@/lib/date';
import type {
  ActivityBucket,
  ActivityBucketCount,
  ActivityRange,
  ActivityStatsSnapshot,
  ReadingStatsSnapshot,
  StatsDashboardPayload,
  StudyEvolutionGranularity,
  StudyStatsRange,
} from '@/types/domain';

const MONTH_SHORT_FMT = new Intl.DateTimeFormat('es', { month: 'short' });
const MONTH_FULL_FMT = new Intl.DateTimeFormat('es', {
  month: 'long',
  year: 'numeric',
});
const DAY_SHORT_FMT = new Intl.DateTimeFormat('es', {
  day: 'numeric',
  month: 'short',
});
const DAY_FULL_FMT = new Intl.DateTimeFormat('es', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const WEEKDAY_DAY_FMT = new Intl.DateTimeFormat('es', {
  weekday: 'short',
  day: 'numeric',
});

function capitalizeFirst(raw: string): string {
  const clean = raw.replace(/\.$/, '').trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : clean;
}

function formatActivityBucketLabels(
  key: string,
  range: ActivityRange,
): { label: string; fullLabel: string } {
  if (range === '6m') {
    const parsed = parseLocalDateKey(`${key}-01`);
    if (!parsed) return { label: key, fullLabel: key };
    return {
      label: capitalizeFirst(MONTH_SHORT_FMT.format(parsed)),
      fullLabel: capitalizeFirst(MONTH_FULL_FMT.format(parsed)),
    };
  }

  const parsed = parseLocalDateKey(key);
  if (!parsed) return { label: key, fullLabel: key };
  const label =
    range === '7d'
      ? capitalizeFirst(WEEKDAY_DAY_FMT.format(parsed))
      : DAY_SHORT_FMT.format(parsed).replace(/\.$/, '');
  return {
    label,
    fullLabel: DAY_FULL_FMT.format(parsed).replace(/\.$/, ''),
  };
}

export function decorateActivityBuckets(
  buckets: ActivityBucketCount[],
  range: ActivityRange,
): ActivityBucket[] {
  return buckets.map((b) => {
    const { label, fullLabel } = formatActivityBucketLabels(b.key, range);
    return {
      key: b.key,
      label,
      fullLabel,
      addedCount: b.addedCount,
      finishedCount: b.finishedCount,
      highlightsCount: b.highlightsCount,
      notesCount: b.notesCount,
    };
  });
}

/**
 * Fetches reading KPIs and breakdowns aggregated inside SQLite.
 */
export async function getReadingStats(): Promise<ReadingStatsSnapshot> {
  return invokeCommand('db_get_reading_stats');
}

/**
 * Fetches activity buckets aggregated inside SQLite and formats localized bucket labels in TS.
 */
export async function getActivityStats(
  range: ActivityRange,
  localDate = formatLocalDateKey(new Date()),
): Promise<ActivityStatsSnapshot> {
  const payload = await invokeCommand('db_get_activity_stats', {
    range,
    localDate,
  });
  return {
    range: payload.range,
    buckets: decorateActivityBuckets(payload.buckets, payload.range),
    totals: payload.totals,
  };
}

/**
 * Fetches reading, activity, study overview, and study evolution stats in a single SQLite IPC.
 */
export async function getStatsDashboard(options: {
  activityRange: ActivityRange;
  studyRange: StudyStatsRange;
  granularity: StudyEvolutionGranularity;
  localDate?: string;
}): Promise<StatsDashboardPayload> {
  return invokeCommand('db_get_stats_dashboard', {
    activityRange: options.activityRange,
    studyRange: options.studyRange,
    granularity: options.granularity,
    localDate: options.localDate ?? formatLocalDateKey(new Date()),
  });
}
