import type { Update } from '@tauri-apps/plugin-updater';
import { create } from 'zustand';
import {
  checkAppUpdate,
  getAppVersionString,
  isUpdaterDevMode,
  isUpdaterSupportedRuntime,
  relaunchAppProcess,
} from '@/services/updaterService';

export type UpdaterStatus =
  'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'up-to-date' | 'error';

interface UpdaterState {
  status: UpdaterStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  releaseNotes: string | null;
  downloadProgress: number | null;
  errorMessage: string | null;
  dismissed: boolean;
  loadCurrentVersion: () => Promise<void>;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  installUpdate: () => Promise<void>;
  dismissBanner: () => void;
  showBanner: () => void;
}

let pendingUpdate: Update | null = null;
let upToDateResetTimer: ReturnType<typeof setTimeout> | null = null;

export interface UpdaterRuntimeDeps {
  isTauri: () => boolean;
  isDev: () => boolean;
  getVersion: () => Promise<string>;
  check: () => Promise<Update | null>;
  relaunch: () => Promise<void>;
}

const defaultUpdaterDeps: UpdaterRuntimeDeps = {
  isTauri: isUpdaterSupportedRuntime,
  isDev: isUpdaterDevMode,
  getVersion: getAppVersionString,
  check: checkAppUpdate,
  relaunch: relaunchAppProcess,
};

let updaterDeps: UpdaterRuntimeDeps = defaultUpdaterDeps;

export function __setUpdaterDepsForTest(overrides: Partial<UpdaterRuntimeDeps> | null): void {
  const metaEnv = (import.meta as { env?: { PROD?: boolean; MODE?: string } }).env;
  if (metaEnv?.PROD && metaEnv.MODE !== 'test') {
    return;
  }
  updaterDeps = overrides ? { ...defaultUpdaterDeps, ...overrides } : defaultUpdaterDeps;
  if (!overrides) {
    pendingUpdate = null;
    clearResetTimer();
  }
}

function extractErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string' &&
    error.message.trim()
  ) {
    return error.message.trim();
  }
  return fallback;
}

function clearResetTimer(): void {
  if (upToDateResetTimer !== null) {
    globalThis.clearTimeout(upToDateResetTimer);
    upToDateResetTimer = null;
  }
}

async function releasePendingUpdate(): Promise<void> {
  if (!pendingUpdate) return;
  const toClose = pendingUpdate;
  pendingUpdate = null;
  try {
    await toClose.close();
  } catch {
    // Ignore cleanup errors on already-consumed update handles.
  }
}

export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  status: 'idle',
  currentVersion: null,
  availableVersion: null,
  releaseNotes: null,
  downloadProgress: null,
  errorMessage: null,
  dismissed: false,

  loadCurrentVersion: async () => {
    if (!updaterDeps.isTauri() || get().currentVersion !== null) return;
    try {
      const version = await updaterDeps.getVersion();
      set({ currentVersion: version });
    } catch {
      // Leave currentVersion null if app metadata is unavailable.
    }
  },

  checkForUpdates: async (options) => {
    const silent = options?.silent ?? false;
    if (!updaterDeps.isTauri()) return;
    if (silent && updaterDeps.isDev()) return;

    const currentStatus = get().status;
    if (
      currentStatus === 'checking' ||
      currentStatus === 'downloading' ||
      currentStatus === 'ready'
    ) {
      return;
    }

    clearResetTimer();
    set({
      status: 'checking',
      errorMessage: null,
      ...(silent ? {} : { dismissed: false }),
    });

    try {
      const update = await updaterDeps.check();
      if (!update) {
        await releasePendingUpdate();
        if (silent) {
          set({
            status: 'idle',
            availableVersion: null,
            releaseNotes: null,
            downloadProgress: null,
          });
        } else {
          set({
            status: 'up-to-date',
            availableVersion: null,
            releaseNotes: null,
            downloadProgress: null,
          });
          upToDateResetTimer = globalThis.setTimeout(() => {
            upToDateResetTimer = null;
            if (get().status === 'up-to-date') {
              set({ status: 'idle' });
            }
          }, 4000);
        }
        return;
      }

      await releasePendingUpdate();
      pendingUpdate = update;
      set({
        status: 'available',
        availableVersion: update.version,
        releaseNotes: update.body?.trim() || null,
        downloadProgress: null,
        errorMessage: null,
        dismissed: false,
      });
    } catch (error) {
      if (silent) {
        await releasePendingUpdate();
        set({
          status: 'idle',
          availableVersion: null,
          releaseNotes: null,
          downloadProgress: null,
          errorMessage: null,
        });
        return;
      }
      const message = extractErrorMessage(error, 'No se pudo comprobar si hay actualizaciones.');
      set({
        status: 'error',
        errorMessage: message,
        dismissed: false,
      });
    }
  },

  installUpdate: async () => {
    const currentStatus = get().status;
    if (!pendingUpdate || (currentStatus !== 'available' && currentStatus !== 'error')) {
      return;
    }

    set({
      status: 'downloading',
      downloadProgress: 0,
      errorMessage: null,
      dismissed: false,
    });

    let totalBytes = 0;
    let downloadedBytes = 0;
    let lastPct: number | null = 0;

    try {
      await pendingUpdate.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? 0;
          downloadedBytes = 0;
          lastPct = totalBytes > 0 ? 0 : null;
          set({ downloadProgress: lastPct });
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            const pct = Math.min(100, Math.round((downloadedBytes / totalBytes) * 100));
            if (pct !== lastPct) {
              lastPct = pct;
              set({ downloadProgress: pct });
            }
          }
        } else if (event.event === 'Finished') {
          lastPct = 100;
          set({ status: 'ready', downloadProgress: 100 });
        }
      });

      pendingUpdate = null;
      set({ status: 'ready', downloadProgress: 100 });
      try {
        await updaterDeps.relaunch();
      } catch (relaunchError) {
        const relaunchMessage = extractErrorMessage(
          relaunchError,
          'Actualización instalada. Reinicia Librory manualmente para aplicarla.',
        );
        set({
          status: 'ready',
          downloadProgress: 100,
          errorMessage: relaunchMessage,
          dismissed: false,
        });
      }
    } catch (error) {
      const message = extractErrorMessage(
        error,
        'Ocurrió un error al descargar o instalar la actualización.',
      );
      set({
        status: 'error',
        errorMessage: message,
        downloadProgress: null,
      });
    }
  },

  dismissBanner: () => set({ dismissed: true }),
  showBanner: () => set({ dismissed: false }),
}));
