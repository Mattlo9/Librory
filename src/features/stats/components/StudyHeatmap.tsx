import { memo, useMemo, useState } from 'react';
import { formatDurationCompact } from '@/features/pomodoro/lib/formatTime';
import { cn } from '@/lib/utils';
import {
  formatLocalDateKey,
  parseLocalDateKey,
} from '@/services/studySessionRepository';
import type { StudyHeatmapDay, StudyStatsRange } from '@/types/domain';

interface StudyHeatmapProps {
  days: StudyHeatmapDay[];
  range: StudyStatsRange;
  rangeStartDate: string | null;
}

interface HeatmapCell {
  day: StudyHeatmapDay;
  detail: string;
}

const INTENSITY_CLASSES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'bg-zinc-200/75 dark:bg-zinc-800/75',
  1: 'bg-[#c7dec9] dark:bg-[#1d3b28]',
  2: 'bg-[#8ab890] dark:bg-[#2a5c3c]',
  3: 'bg-[#528a5d] dark:bg-[#3d8455]',
  4: 'bg-[#2d5e3b] dark:bg-[#5cb874]',
};

const DAY_ROW_LABELS: Array<string> = ['Lun', '', 'Mié', '', 'Vie', '', ''];

const SHORT_MONTH_FORMATTER = new Intl.DateTimeFormat('es', { month: 'short' });
const FULL_DATE_FORMATTER = new Intl.DateTimeFormat('es', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

function formatMonthLabel(dateKey: string): string {
  const parsed = parseLocalDateKey(dateKey);
  if (!parsed) return '';
  const raw = SHORT_MONTH_FORMATTER.format(parsed).replace(/\.$/, '');
  return raw.toLowerCase();
}

function formatDayDetail(day: StudyHeatmapDay): string {
  const parsed = parseLocalDateKey(day.date);
  const dateLabel = parsed ? FULL_DATE_FORMATTER.format(parsed) : day.date;
  if (day.sessions === 0) {
    return `${dateLabel}: Sin sesiones`;
  }
  const sessionWord = day.sessions === 1 ? 'sesión' : 'sesiones';
  return `${dateLabel}: ${day.sessions} ${sessionWord} · ${formatDurationCompact(day.focusSeconds)}`;
}

interface StudyHeatmapGridProps {
  weeks: HeatmapCell[][];
  monthLabels: Map<number, string>;
  todayKey: string;
  range: StudyStatsRange;
  rangeStartDate: string | null;
  onHoverDetail: (detail: string | null) => void;
}

const StudyHeatmapGrid = memo(function StudyHeatmapGrid({
  weeks,
  monthLabels,
  todayKey,
  range,
  rangeStartDate,
  onHoverDetail,
}: StudyHeatmapGridProps) {
  const gridColumnsStyle = useMemo(
    () => ({
      gridTemplateColumns: `repeat(${Math.max(1, weeks.length)}, minmax(11px, 1fr))`,
    }),
    [weeks.length],
  );

  return (
    <div className="scrollbar-subtle overflow-x-auto pb-1">
      <div className="inline-flex min-w-full flex-col gap-1.5">
        {/* Month labels row */}
        <div className="flex items-end gap-2">
          <div className="w-6 shrink-0" aria-hidden="true" />
          <div className="grid flex-1 gap-[3px]" style={gridColumnsStyle}>
            {weeks.map((week, colIndex) => {
              const label = monthLabels.get(colIndex);
              return (
                <div
                  key={week[0]?.day.date ?? colIndex}
                  className="relative h-3.5"
                >
                  {label ? (
                    <span className="absolute bottom-0 left-0 whitespace-nowrap text-[10px] leading-none text-muted-foreground">
                      {label}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {/* Day labels + 7-row cells */}
        <div className="flex items-stretch gap-2">
          <div
            aria-hidden="true"
            className="grid w-6 shrink-0 grid-rows-7 gap-[3px] text-[10px] text-muted-foreground"
          >
            {DAY_ROW_LABELS.map((label, rowIdx) => (
              <span key={rowIdx} className="flex items-center leading-none">
                {label}
              </span>
            ))}
          </div>

          <div
            className="grid flex-1 gap-[3px]"
            style={gridColumnsStyle}
            onMouseLeave={() => onHoverDetail(null)}
          >
            {weeks.map((week, colIndex) => (
              <div
                key={week[0]?.day.date ?? colIndex}
                className="grid grid-rows-7 gap-[3px]"
              >
                {Array.from({ length: 7 }, (_, rowIdx) => {
                  const cell = week[rowIdx];
                  if (!cell) {
                    return (
                      <div
                        key={`empty-${colIndex}-${rowIdx}`}
                        aria-hidden="true"
                        className="aspect-square"
                      />
                    );
                  }

                  const { day, detail } = cell;
                  const isToday = day.date === todayKey;
                  const isOutOfRange =
                    range !== 'all' &&
                    rangeStartDate !== null &&
                    day.date < rangeStartDate;

                  return (
                    <button
                      key={day.date}
                      type="button"
                      aria-label={detail}
                      title={detail}
                      onMouseEnter={() => onHoverDetail(detail)}
                      onFocus={() => onHoverDetail(detail)}
                      onBlur={() => onHoverDetail(null)}
                      className={cn(
                        'aspect-square w-full rounded-[3px] transition-opacity outline-none focus-visible:ring-1 focus-visible:ring-ring',
                        INTENSITY_CLASSES[day.intensity],
                        isToday && 'ring-1 ring-foreground/45',
                        isOutOfRange && 'opacity-35',
                      )}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
});

/**
 * 53-week Monday-first calendar heatmap showing daily focused study intensity in 5 green tiers.
 */
export function StudyHeatmap({
  days,
  range,
  rangeStartDate,
}: StudyHeatmapProps) {
  const [hoveredDetail, setHoveredDetail] = useState<string | null>(null);
  const todayKey =
    days[days.length - 1]?.date ?? formatLocalDateKey(new Date());

  const { weeks, monthLabels } = useMemo(() => {
    const columns: HeatmapCell[][] = [];
    for (let idx = 0; idx < days.length; idx += 7) {
      const slice = days.slice(idx, idx + 7);
      columns.push(
        slice.map((day) => ({
          day,
          detail: formatDayDetail(day),
        })),
      );
    }

    const candidates: Array<{ col: number; label: string }> = [];
    let prevMonthKey: string | null = null;

    columns.forEach((week, colIndex) => {
      const anchor = week[0]?.day;
      if (!anchor) return;
      const monthKey = anchor.date.slice(0, 7);
      if (monthKey !== prevMonthKey) {
        candidates.push({ col: colIndex, label: formatMonthLabel(anchor.date) });
        prevMonthKey = monthKey;
      }
    });

    const filteredLabels = new Map<number, string>();
    candidates.forEach((entry, index) => {
      const next = candidates[index + 1];
      if (entry.col === 0 && next && next.col < 3) {
        return;
      }
      filteredLabels.set(entry.col, entry.label);
    });

    return { weeks: columns, monthLabels: filteredLabels };
  }, [days]);

  return (
    <div className="space-y-2.5">
      <StudyHeatmapGrid
        weeks={weeks}
        monthLabels={monthLabels}
        todayKey={todayKey}
        range={range}
        rangeStartDate={rangeStartDate}
        onHoverDetail={setHoveredDetail}
      />

      {/* Bottom hover detail + legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="min-h-4 truncate">
          {hoveredDetail ?? 'Pasa el cursor por un día para ver el detalle'}
        </span>

        <div className="flex items-center gap-1.5">
          <span>Menos</span>
          {([0, 1, 2, 3, 4] as const).map((level) => (
            <span
              key={level}
              aria-hidden="true"
              className={cn('size-2.5 rounded-[2px]', INTENSITY_CLASSES[level])}
            />
          ))}
          <span>Más</span>
        </div>
      </div>
    </div>
  );
}
