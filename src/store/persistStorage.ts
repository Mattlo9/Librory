import type { PersistStorage, StorageValue } from 'zustand/middleware';

const lastSerializedByStorage = new WeakMap<Storage, Map<string, string>>();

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

/**
 * Returns a Zustand PersistStorage backed by lazily-resolved `localStorage` that
 * deduplicates identical serialized writes per `(storageRef, key)` using a WeakMap.
 */
export function createDedupLocalStorage<T>(): PersistStorage<T> {
  return {
    getItem(name: string): StorageValue<T> | null {
      const storage = resolveLocalStorage();
      if (!storage) return null;

      let raw: string | null;
      try {
        raw = storage.getItem(name);
      } catch {
        return null;
      }

      const cache = lastSerializedByStorage.get(storage);
      if (raw === null) {
        cache?.delete(name);
        return null;
      }

      try {
        const parsed = JSON.parse(raw) as StorageValue<T>;
        getStorageCache(storage).set(name, raw);
        return parsed;
      } catch {
        cache?.delete(name);
        return null;
      }
    },

    setItem(name: string, value: StorageValue<T>): void {
      const storage = resolveLocalStorage();
      if (!storage) return;

      const serialized = JSON.stringify(value);
      const cache = getStorageCache(storage);
      if (cache.get(name) === serialized) {
        return;
      }

      try {
        storage.setItem(name, serialized);
        cache.set(name, serialized);
      } catch {
        // Ignore quota or private-mode write failures without poisoning the cache.
      }
    },

    removeItem(name: string): void {
      const storage = resolveLocalStorage();
      if (!storage) return;

      lastSerializedByStorage.get(storage)?.delete(name);
      try {
        storage.removeItem(name);
      } catch {
        // Ignore storage removal errors.
      }
    },
  };
}
