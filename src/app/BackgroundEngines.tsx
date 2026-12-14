import { memo } from 'react';
import { UpdateNoticeBanner } from '@/components/UpdateNoticeBanner';
import { PomodoroEngine } from '@/features/pomodoro/components/PomodoroEngine';
import { PomodoroNoticeBanner } from '@/features/pomodoro/components/PomodoroNoticeBanner';
import { BookIndexingEngine } from '@/features/search/components/BookIndexingEngine';
import { IndexingStatusBanner } from '@/features/search/components/IndexingStatusBanner';
import { useThemeSync } from '@/hooks/useTheme';

const ThemeSync = memo(function ThemeSync() {
  useThemeSync();
  return null;
});

interface BackgroundEnginesProps {
  tauriActive: boolean;
}

/**
 * Mounts headless desktop synchronization engines (theme, Pomodoro clock, book indexer)
 * and the global notification banners.
 */
export function BackgroundEngines({ tauriActive }: BackgroundEnginesProps) {
  return (
    <>
      <ThemeSync />
      {tauriActive ? (
        <>
          <PomodoroEngine />
          <BookIndexingEngine enabled={tauriActive} />
          <div className="pointer-events-none fixed right-5 bottom-16 z-50 flex flex-col-reverse items-end gap-2.5">
            <PomodoroNoticeBanner />
            <IndexingStatusBanner />
            <UpdateNoticeBanner tauriActive={tauriActive} />
          </div>
        </>
      ) : null}
    </>
  );
}
