import { useEffect, useState } from 'react';

/**
 * Returns a debounced copy of `value` that settles after `delayMs` milliseconds
 * without changes. Useful for debouncing FTS5 queries while keeping inputs responsive.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    if (delayMs <= 0) {
      setDebounced(value);
      return;
    }

    const timer = globalThis.setTimeout(() => {
      setDebounced(value);
    }, delayMs);

    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [value, delayMs]);

  return debounced;
}
