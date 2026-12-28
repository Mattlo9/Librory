import type { PersistStorage, StorageValue } from 'zustand/middleware';

const lastSerializedByStorage = new WeakMap<Storage, Map<string, string>>();
const lastValueByStorage = new WeakMap<Storage, Map<string, unknown>>();
const pendingWritesByStorage = new WeakMap<
  Storage,
  Map<string, { serialized: string; value: unknown }>
>();
const pendingFlushTimers = new WeakMap<Storage, ReturnType<typeof setTimeout>>();
const registeredFlushers = new Set<() => void>();
let lifecycleFlushBound = false;

export interface DedupLocalStorageOptions {
  /**
   * Optional write-coalescing window in milliseconds. When omitted or 0, writes stay
   * synchronous with WeakMap deduplication (preserving test and shutdown safety).
   */
  coalesceMs?: number;
}

function resolveLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore SecurityError when window.localStorage is inaccessible.
  }

  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore SecurityError when globalThis.localStorage is inaccessible.
  }

  return null;
}

function getStorageCache(storage: Storage): Map<string, string> {
  let cache = lastSerializedByStorage.get(storage);
  if (!cache) {
    cache = new Map<string, string>();
    lastSerializedByStorage.set(storage, cache);
  }
  return cache;
}

function getValueCache(storage: Storage): Map<string, unknown> {
  let cache = lastValueByStorage.get(storage);
  if (!cache) {
    cache = new Map<string, unknown>();
    lastValueByStorage.set(storage, cache);
  }
  return cache;
}

function getPendingWrites(storage: Storage): Map<string, { serialized: string; value: unknown }> {
  let pending = pendingWritesByStorage.get(storage);
  if (!pending) {
    pending = new Map();
    pendingWritesByStorage.set(storage, pending);
  }
  return pending;
}

function flushStorage(storage: Storage): void {
  const timer = pendingFlushTimers.get(storage);
  if (timer !== undefined) {
    clearTimeout(timer);
    pendingFlushTimers.delete(storage);
  }

  const pending = pendingWritesByStorage.get(storage);
  if (!pending || pending.size === 0) return;

  const cache = getStorageCache(storage);
  const valueCache = getValueCache(storage);
  const entries = Array.from(pending.entries());
  pending.clear();

  for (const [name, entry] of entries) {
    if (cache.get(name) === entry.serialized) {
      valueCache.set(name, entry.value);
      continue;
    }
    try {
      storage.setItem(name, entry.serialized);
      cache.set(name, entry.serialized);
      valueCache.set(name, entry.value);
    } catch {
      // Ignore quota or private-mode write failures without poisoning the cache.
    }
  }
}

function flushAllRegistered(): void {
  for (const flush of registeredFlushers) {
    flush();
  }
}

function bindLifecycleFlush(): void {
  if (lifecycleFlushBound || typeof window === 'undefined') return;
  if (typeof window.addEventListener !== 'function') return;
  lifecycleFlushBound = true;
  window.addEventListener('pagehide', flushAllRegistered);
}

/**
 * Flushes any queued coalesced writes across active storage adapters immediately.
 */
export function flushDedupLocalStorageWrites(): void {
  for (const flush of registeredFlushers) {
    flush();
  }
}

/**
 * Returns a Zustand PersistStorage backed by lazily-resolved `localStorage` that
 * deduplicates identical serialized writes per `(storageRef, key)` using a WeakMap,
 * and supports optional timer-based write coalescing with automatic pagehide flushing.
 */
export function createDedupLocalStorage<T>(options?: DedupLocalStorageOptions): PersistStorage<T> {
  const coalesceMs = options?.coalesceMs && options.coalesceMs > 0 ? options.coalesceMs : 0;

  if (coalesceMs > 0) {
    bindLifecycleFlush();
    const flusher = () => {
      const storage = resolveLocalStorage();
      if (storage) flushStorage(storage);
    };
    registeredFlushers.add(flusher);
  }

  return {
    getItem(name: string): StorageValue<T> | null {
      const storage = resolveLocalStorage();
      if (!storage) return null;

      const pending = pendingWritesByStorage.get(storage);
      if (pending?.has(name)) {
        flushStorage(storage);
      }

      let raw: string | null;
      try {
        raw = storage.getItem(name);
      } catch {
        return null;
      }

      const cache = lastSerializedByStorage.get(storage);
      const valueCache = lastValueByStorage.get(storage);
      if (raw === null) {
        cache?.delete(name);
        valueCache?.delete(name);
        return null;
      }

      try {
        const parsed = JSON.parse(raw) as StorageValue<T>;
        getStorageCache(storage).set(name, raw);
        getValueCache(storage).set(name, parsed);
        return parsed;
      } catch {
        cache?.delete(name);
        valueCache?.delete(name);
        return null;
      }
    },

    setItem(name: string, value: StorageValue<T>): void {
      const storage = resolveLocalStorage();
      if (!storage) return;

      const valueCache = getValueCache(storage);
      const pending = pendingWritesByStorage.get(storage);
      if (valueCache.get(name) === value) {
        pending?.delete(name);
        return;
      }

      const serialized = JSON.stringify(value);
      const cache = getStorageCache(storage);
      if (!pending?.has(name) && cache.get(name) === serialized) {
        valueCache.set(name, value);
        return;
      }

      if (coalesceMs > 0) {
        const pendingMap = getPendingWrites(storage);
        pendingMap.set(name, { serialized, value });
        if (!pendingFlushTimers.has(storage)) {
          const timer = setTimeout(() => {
            pendingFlushTimers.delete(storage);
            flushStorage(storage);
          }, coalesceMs);
          pendingFlushTimers.set(storage, timer);
        }
        return;
      }

      pending?.delete(name);
      try {
        storage.setItem(name, serialized);
        cache.set(name, serialized);
        valueCache.set(name, value);
      } catch {
        // Ignore quota or private-mode write failures without poisoning the cache.
      }
    },

    removeItem(name: string): void {
      const storage = resolveLocalStorage();
      if (!storage) return;

      pendingWritesByStorage.get(storage)?.delete(name);
      lastSerializedByStorage.get(storage)?.delete(name);
      lastValueByStorage.get(storage)?.delete(name);
      try {
        storage.removeItem(name);
      } catch {
        // Ignore storage removal errors.
      }
    },
  };
}
