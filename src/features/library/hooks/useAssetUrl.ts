import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { isSafeStoredCoverPath } from '@/lib/validation';
import { isTauriRuntime } from '@/services/db';
import { buildAssetUrlSync, getAppDataDir } from '@/services/fileService';

const APP_DATA_DIR_QUERY_KEY = ['app', 'data-dir'] as const;

const coverNonces = new Map<string, number>();
const listenersByPath = new Map<string, Set<() => void>>();

function subscribeCoverNonce(
  coverPath: string | null,
  listener: () => void,
): () => void {
  if (!coverPath) return () => {};

  let listeners = listenersByPath.get(coverPath);
  if (!listeners) {
    listeners = new Set();
    listenersByPath.set(coverPath, listeners);
  }
  listeners.add(listener);

  return () => {
    const current = listenersByPath.get(coverPath);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersByPath.delete(coverPath);
    }
  };
}

/**
 * Increments the per-path cache-busting nonce for a cover so only components displaying
 * that specific cover re-resolve its asset URL (e.g. after cover regeneration or clearing).
 */
export function bumpCoverNonce(coverPath: string | null | undefined): void {
  if (!coverPath || !isSafeStoredCoverPath(coverPath)) return;

  coverNonces.set(coverPath, (coverNonces.get(coverPath) ?? 0) + 1);
  const listeners = listenersByPath.get(coverPath);
  if (!listeners) return;

  for (const listener of listeners) {
    listener();
  }
}

/**
 * Resolves a strictly validated stored cover path (`covers/<id>.webp`) synchronously
 * using a single cached `appDataDir` query per session and per-path nonce cache-busting.
 */
export function useAssetUrl(
  relativePath: string | null | undefined,
  cacheBust?: string | number | null,
): string | null {
  const tauriActive = isTauriRuntime();
  const validCoverPath = isSafeStoredCoverPath(relativePath) ? relativePath : null;

  const { data: appDataDir } = useQuery({
    queryKey: APP_DATA_DIR_QUERY_KEY,
    queryFn: getAppDataDir,
    enabled: Boolean(tauriActive && validCoverPath),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });

  const subscribe = useCallback(
    (listener: () => void) => subscribeCoverNonce(validCoverPath, listener),
    [validCoverPath],
  );
  const getSnapshot = useCallback(
    () => (validCoverPath ? (coverNonces.get(validCoverPath) ?? 0) : 0),
    [validCoverPath],
  );
  const pathNonce = useSyncExternalStore(subscribe, getSnapshot, () => 0);

  const effectiveBust =
    cacheBust !== undefined && cacheBust !== null && cacheBust !== ''
      ? cacheBust
      : pathNonce > 0
        ? pathNonce
        : null;

  return useMemo(() => {
    if (!tauriActive || !appDataDir || !validCoverPath) {
      return null;
    }
    return buildAssetUrlSync(appDataDir, validCoverPath, effectiveBust);
  }, [tauriActive, appDataDir, validCoverPath, effectiveBust]);
}
