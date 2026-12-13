import { afterEach, describe, expect, test } from 'bun:test';
import type { DownloadEvent, Update } from '@tauri-apps/plugin-updater';
import { __setUpdaterDepsForTest, useUpdaterStore } from '@/store/updaterStore';

function resetStoreState() {
  __setUpdaterDepsForTest(null);
  useUpdaterStore.setState({
    status: 'idle',
    currentVersion: null,
    availableVersion: null,
    releaseNotes: null,
    downloadProgress: null,
    errorMessage: null,
    dismissed: false,
  });
}

function makeFakeUpdate(
  overrides: Partial<{
    version: string;
    body: string | null;
    close: () => Promise<void>;
    downloadAndInstall: (
      cb: (event: DownloadEvent) => void,
    ) => Promise<void>;
  }> = {},
): Update {
  return {
    version: overrides.version ?? '0.4.2',
    body: overrides.body ?? 'Mejoras de rendimiento y correcciones.',
    close: overrides.close ?? (async () => {}),
    downloadAndInstall:
      overrides.downloadAndInstall ??
      (async (cb) => {
        cb({ event: 'Started', data: { contentLength: 200 } });
        cb({ event: 'Progress', data: { chunkLength: 100 } });
        cb({ event: 'Progress', data: { chunkLength: 100 } });
        cb({ event: 'Finished' });
      }),
  } as unknown as Update;
}

describe('Updater store state machine (useUpdaterStore)', () => {
  afterEach(() => {
    resetStoreState();
  });

  test('no-ops cleanly outside Tauri runtime', async () => {
    let checked = false;
    __setUpdaterDepsForTest({
      isTauri: () => false,
      check: async () => {
        checked = true;
        return null;
      },
    });

    await useUpdaterStore.getState().loadCurrentVersion();
    await useUpdaterStore.getState().checkForUpdates();

    expect(checked).toBe(false);
    expect(useUpdaterStore.getState().status).toBe('idle');
    expect(useUpdaterStore.getState().currentVersion).toBeNull();
  });

  test('loads current version once and handles available -> download -> ready -> relaunch', async () => {
    let closeCount = 0;
    let relaunched = 0;
    let versionCalls = 0;

    __setUpdaterDepsForTest({
      isTauri: () => true,
      isDev: () => false,
      getVersion: async () => {
        versionCalls += 1;
        return '0.4.1';
      },
      check: async () =>
        makeFakeUpdate({
          version: '0.4.2',
          body: '  Sin emojis ni texto extraño  ',
          close: async () => {
            closeCount += 1;
          },
        }),
      relaunch: async () => {
        relaunched += 1;
      },
    });

    await useUpdaterStore.getState().loadCurrentVersion();
    await useUpdaterStore.getState().loadCurrentVersion();
    expect(versionCalls).toBe(1);
    expect(useUpdaterStore.getState().currentVersion).toBe('0.4.1');

    // First check gets update 0.4.2
    await useUpdaterStore.getState().checkForUpdates();
    let state = useUpdaterStore.getState();
    expect(state.status).toBe('available');
    expect(state.availableVersion).toBe('0.4.2');
    expect(state.releaseNotes).toBe('Sin emojis ni texto extraño');
    expect(state.dismissed).toBe(false);

    // Banner dismiss & restore
    state.dismissBanner();
    expect(useUpdaterStore.getState().dismissed).toBe(true);
    state.showBanner();
    expect(useUpdaterStore.getState().dismissed).toBe(false);

    // Second check closes prior update handle before installing
    await useUpdaterStore.getState().checkForUpdates();
    expect(closeCount).toBe(1);

    await useUpdaterStore.getState().installUpdate();
    state = useUpdaterStore.getState();
    expect(state.status).toBe('ready');
    expect(state.downloadProgress).toBe(100);
    expect(relaunched).toBe(1);
  });

  test('handles up-to-date, silent DEV bypass, concurrent guards, and error states', async () => {
    __setUpdaterDepsForTest({
      isTauri: () => true,
      isDev: () => true,
      check: async () => null,
    });

    // Silent checks skip during DEV
    await useUpdaterStore.getState().checkForUpdates({ silent: true });
    expect(useUpdaterStore.getState().status).toBe('idle');

    // Manual check finds no update -> up-to-date
    await useUpdaterStore.getState().checkForUpdates({ silent: false });
    expect(useUpdaterStore.getState().status).toBe('up-to-date');

    // Silent error resets cleanly to idle
    __setUpdaterDepsForTest({
      isTauri: () => true,
      isDev: () => false,
      check: async () => {
        throw new Error('Network unreachable');
      },
    });
    await useUpdaterStore.getState().checkForUpdates({ silent: true });
    expect(useUpdaterStore.getState().status).toBe('idle');
    expect(useUpdaterStore.getState().errorMessage).toBeNull();

    // Non-silent error sets error status and message
    await useUpdaterStore.getState().checkForUpdates({ silent: false });
    expect(useUpdaterStore.getState().status).toBe('error');
    expect(useUpdaterStore.getState().errorMessage).toBe('Network unreachable');

    // Failed install transitions to error without relaunching
    let relaunched = false;
    __setUpdaterDepsForTest({
      isTauri: () => true,
      isDev: () => false,
      check: async () =>
        makeFakeUpdate({
          downloadAndInstall: async () => {
            throw new Error('Checksum mismatch');
          },
        }),
      relaunch: async () => {
        relaunched = true;
      },
    });
    await useUpdaterStore.getState().checkForUpdates();
    await useUpdaterStore.getState().installUpdate();
    expect(useUpdaterStore.getState().status).toBe('error');
    expect(useUpdaterStore.getState().errorMessage).toBe('Checksum mismatch');
    expect(useUpdaterStore.getState().downloadProgress).toBeNull();
    expect(relaunched).toBe(false);
  });
});
