import { useEffect, useState } from 'react';
import { formatLocalDateKey } from '@/lib/date';

/**
 * Returns the current `YYYY-MM-DD` local date key and rolls over cleanly at midnight
 * or when the app regains visibility/focus after sleep.
 */
export function useLocalDateKey(): string {
  const [localDate, setLocalDate] = useState(() => formatLocalDateKey(new Date()));

  useEffect(() => {
    const refreshIfChanged = () => {
      const next = formatLocalDateKey(new Date());
      setLocalDate((prev) => (prev === next ? prev : next));
    };

    const scheduleMidnightCheck = (): number => {
      const now = new Date();
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        1,
        0,
      );
      const delayMs = Math.max(1_000, nextMidnight.getTime() - now.getTime());
      return window.setTimeout(() => {
        refreshIfChanged();
        timerId = scheduleMidnightCheck();
      }, delayMs);
    };

    let timerId = scheduleMidnightCheck();
    const handleFocus = () => refreshIfChanged();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshIfChanged();
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearTimeout(timerId);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  return localDate;
}
