import { getVersion } from '@tauri-apps/api/app';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { create } from 'zustand';

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'up-to-date'
  | 'error';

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
let upToDateResetTimer: number | null = null;

function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function clearResetTimer(): void {
  if (upToDateResetTimer !== null) {
    window.clearTimeout(upToDateResetTimer);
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
    if (!isTauriEnvironment() || get().currentVersion !== null) return;
    try {
      const version = await getVersion();
      set({ currentVersion: version });
    } catch {
      // Leave currentVersion null if app metadata is unavailable.
    }
  },

  checkForUpdates: async (options) => {
    const silent = options?.silent ?? false;
    if (!isTauriEnvironment()) return;
    if (silent && import.meta.env.DEV) return;

    const currentStatus = get().status;
    if (currentStatus === 'checking' || currentStatus === 'downloading') return;

    clearResetTimer();
    set({
      status: 'checking',
      errorMessage: null,
      ...(silent ? {} : { dismissed: false }),
    });

    try {
      const update = await check();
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
          upToDateResetTimer = window.setTimeout(() => {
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
        set({ status: 'idle', errorMessage: null });
        return;
      }
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'No se pudo comprobar si hay actualizaciones.';
      set({
        status: 'error',
        errorMessage: message,
        dismissed: false,
      });
    }
  },

  installUpdate: async () => {
    if (!pendingUpdate || get().status === 'downloading') return;

    set({
      status: 'downloading',
      downloadProgress: 0,
      errorMessage: null,
      dismissed: false,
    });

    let totalBytes = 0;
    let downloadedBytes = 0;

    try {
      await pendingUpdate.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? 0;
          downloadedBytes = 0;
          set({ downloadProgress: totalBytes > 0 ? 0 : null });
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            const pct = Math.min(
              100,
              Math.round((downloadedBytes / totalBytes) * 100),
            );
            set({ downloadProgress: pct });
          }
        } else if (event.event === 'Finished') {
          set({ status: 'ready', downloadProgress: 100 });
        }
      });

      pendingUpdate = null;
      set({ status: 'ready', downloadProgress: 100 });
      await relaunch();
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Ocurrió un error al descargar o instalar la actualización.';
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
