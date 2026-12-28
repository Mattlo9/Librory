import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { isSafeStoredCoverPath } from '@/lib/validation';
import { isTauriRuntime } from '@/ipc/client';
import { buildAssetUrlSync, getAppDataDir } from '@/services/fileService';

let cachedAppDataDir: string | null = null;
let appDataDirInFlight: Promise<string | null> | null = null;
const appDataDirListeners = new Set<() => void>();

let fetchAppDataDirImpl: () => Promise<string> = getAppDataDir;

export function __resetAppDataDirSingletonForTest(loader?: () => Promise<string>): void {
  cachedAppDataDir = null;
  appDataDirInFlight = null;
  appDataDirListeners.clear();
  fetchAppDataDirImpl = loader ?? getAppDataDir;
}

function noopSubscribe(): () => void {
  return () => {};
}

function ensureAppDataDirLoaded(): void {
  if (cachedAppDataDir !== null || appDataDirInFlight !== null) {
    return;
  }
  appDataDirInFlight = fetchAppDataDirImpl()
    .then((dir) => {
      cachedAppDataDir = dir;
      appDataDirInFlight = null;
      for (const listener of Array.from(appDataDirListeners)) {
        listener();
      }
      appDataDirListeners.clear();
      return dir;
    })
    .catch(() => {
      appDataDirInFlight = null;
      return null;
    });
}

function subscribeAppDataDir(listener: () => void): () => void {
  if (cachedAppDataDir !== null) {
    return () => {};
  }
  appDataDirListeners.add(listener);
  ensureAppDataDirLoaded();
  return () => {
    appDataDirListeners.delete(listener);
  };
}

function getAppDataDirSnapshot(): string | null {
  return cachedAppDataDir;
}

const coverNonces = new Map<string, number>();
const listenersByPath = new Map<string, Set<() => void>>();

function subscribeCoverNonce(coverPath: string | null, listener: () => void): () => void {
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
 * Increments all tracked cover nonces (e.g. after a full backup restore replaces files on disk)
 * so WebView re-fetches updated cover images instead of serving stale cached entries.
 */
export function bumpAllCoverNonces(): void {
  const keys = new Set<string>([...coverNonces.keys(), ...listenersByPath.keys()]);
  for (const key of keys) {
    coverNonces.set(key, (coverNonces.get(key) ?? 0) + 1);
    const listeners = listenersByPath.get(key);
    if (!listeners) continue;
    for (const listener of listeners) {
      listener();
    }
  }
}

/**
 * Resolves a strictly validated stored cover path (`covers/<id>.webp`) synchronously
 * using a module-level `appDataDir` singleton (zero per-card QueryObservers) and per-path nonce cache-busting.
 */
export function useAssetUrl(
  relativePath: string | null | undefined,
  cacheBust?: string | number | null,
): string | null {
  const tauriActive = isTauriRuntime();
  const validCoverPath = isSafeStoredCoverPath(relativePath) ? relativePath : null;
  const shouldLoadDir = Boolean(tauriActive && validCoverPath);

  const subscribeDir = useCallback(
    (listener: () => void) => (shouldLoadDir ? subscribeAppDataDir(listener) : noopSubscribe()),
    [shouldLoadDir],
  );
  const appDataDir = useSyncExternalStore(subscribeDir, getAppDataDirSnapshot, () => null);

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
