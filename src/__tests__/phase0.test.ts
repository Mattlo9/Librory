import { describe, expect, test } from 'bun:test';
import { NoteAutosaveQueue, type NoteAutosaveStatus } from '@/features/notes/lib/noteAutosaveQueue';
import { POMODORO_SLEEP_GAP_MS, usePomodoroSessionStore } from '@/store/pomodoroSessionStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { buildLatestJsonManifest } from '../../.github/scripts/build-latest-json.mjs';

function resetPomodoroStoreForTest() {
  const store = usePomodoroSessionStore.getState();
  store.reset();
  store.selectPhase('focus');
  store.updateSettings({
    focusMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    cyclesBeforeLongBreak: 4,
    autoStartNext: false,
    soundEnabled: true,
  });
  store.setLinkedBook(null);
  store.setReaderBook(null);
  store.setNotice(null);
}

describe('Pomodoro Phase 0 reliability and deletion cleanup', () => {
  test('clearDeletedBooks clears linked, active session, and reader book references only for deleted IDs', () => {
    resetPomodoroStoreForTest();

    usePomodoroSessionStore.getState().setLinkedBook({ id: 'book-a', title: 'Libro A' });
    usePomodoroSessionStore.getState().setReaderBook({ id: 'book-a', title: 'Libro A' });
    usePomodoroSessionStore.getState().start();

    expect(usePomodoroSessionStore.getState().sessionItemId).toBe('book-a');
    expect(usePreferencesStore.getState().linkedItemId).toBe('book-a');

    // Deleting an unrelated book leaves current linkage intact
    usePomodoroSessionStore.getState().clearDeletedBooks(['book-other']);
    expect(usePreferencesStore.getState().linkedItemId).toBe('book-a');
    expect(usePomodoroSessionStore.getState().sessionItemId).toBe('book-a');
    expect(usePomodoroSessionStore.getState().readerBook?.id).toBe('book-a');

    // Deleting the linked book clears all references cleanly
    usePomodoroSessionStore.getState().clearDeletedBooks(['book-a']);
    const after = usePomodoroSessionStore.getState();
    const afterPrefs = usePreferencesStore.getState();
    expect(afterPrefs.linkedItemId).toBe(null);
    expect(afterPrefs.linkedItemTitle).toBe(null);
    expect(after.sessionItemId).toBe(null);
    expect(after.sessionItemTitle).toBe(null);
    expect(after.readerBook).toBe(null);
    expect(after.manualBookOverrideInReader).toBe(false);

    resetPomodoroStoreForTest();
  });

  test('detects OS sleep gaps in tick(), pauses with pre-sleep elapsed time, and never emits ghost sessions', () => {
    resetPomodoroStoreForTest();
    usePomodoroSessionStore.getState().start();
    const t0 = usePomodoroSessionStore.getState().lastTickMs!;

    // Normal ticks advance in 1-minute steps for 10 minutes
    let midTick = t0;
    for (let m = 1; m <= 10; m += 1) {
      midTick = t0 + m * 60_000;
      expect(usePomodoroSessionStore.getState().tick(midTick)).toBe(null);
    }
    expect(usePomodoroSessionStore.getState().status).toBe('running');

    // Simulate 3-hour OS sleep after midTick
    const wakeMs = midTick + 3 * 60 * 60 * 1000;
    const ghostPayload = usePomodoroSessionStore.getState().tick(wakeMs);
    expect(ghostPayload).toBe(null);

    const afterWake = usePomodoroSessionStore.getState();
    expect(afterWake.status).toBe('paused');
    expect(afterWake.accumulatedSeconds).toBe(600);
    expect(afterWake.remainingSeconds).toBe(900);
    expect(afterWake.notice?.kind).toBe('info');

    // Break sleep recovery never auto-starts focus even if autoStartNext is enabled
    resetPomodoroStoreForTest();
    usePomodoroSessionStore.getState().updateSettings({ autoStartNext: true });
    usePomodoroSessionStore.getState().selectPhase('short_break');
    usePomodoroSessionStore.getState().start();
    const breakStart = usePomodoroSessionStore.getState().lastTickMs!;
    const afterBreakSleep = breakStart + POMODORO_SLEEP_GAP_MS + 600_000;
    expect(usePomodoroSessionStore.getState().tick(afterBreakSleep)).toBe(null);
    expect(usePomodoroSessionStore.getState().phase).toBe('focus');
    expect(usePomodoroSessionStore.getState().status).toBe('idle');
    expect(usePomodoroSessionStore.getState().notice?.kind).toBe('info');

    // Normal focus completion bounds ended_at to targetEndMs
    resetPomodoroStoreForTest();
    usePomodoroSessionStore.getState().start();
    const startMs = usePomodoroSessionStore.getState().lastTickMs!;
    const targetEndMs = usePomodoroSessionStore.getState().targetEndMs!;
    for (let t = startMs + 60_000; t < targetEndMs; t += 60_000) {
      expect(usePomodoroSessionStore.getState().tick(t)).toBe(null);
    }
    expect(usePomodoroSessionStore.getState().tick(targetEndMs - 1000)).toBe(null);
    const completed = usePomodoroSessionStore.getState().tick(targetEndMs + 250);
    expect(completed).not.toBe(null);
    expect(completed?.ended_at).toBe(new Date(targetEndMs).toISOString());
    expect(startMs).toBeLessThan(targetEndMs);

    resetPomodoroStoreForTest();
  });

  test('transactional partial save preserves elapsed state on DB failure and commits cleanly on success', () => {
    resetPomodoroStoreForTest();
    usePomodoroSessionStore.getState().start();
    const startMs = usePomodoroSessionStore.getState().lastTickMs!;

    // Below 60s returns null
    expect(usePomodoroSessionStore.getState().preparePartialSession(startMs + 30_000)).toBe(null);

    // Advance normal heartbeats (< POMODORO_SLEEP_GAP_MS) before reading 3 minutes elapsed.
    expect(usePomodoroSessionStore.getState().tick(startMs + 60_000)).toBe(null);
    expect(usePomodoroSessionStore.getState().tick(startMs + 120_000)).toBe(null);

    // At 3 minutes, preparePartialSession pauses and returns payload without clearing session
    const snap = usePomodoroSessionStore.getState().preparePartialSession(startMs + 180_000);
    expect(snap).not.toBe(null);
    expect(snap?.elapsedMinutes).toBe(3);
    expect(snap?.payload.duration_seconds).toBe(180);
    expect(snap?.payload.completed).toBe(false);
    expect(usePomodoroSessionStore.getState().status).toBe('paused');
    expect(usePomodoroSessionStore.getState().getElapsedFocusSeconds()).toBe(180);

    // Simulated DB failure leaves time paused & allows error notice without chime kind
    usePomodoroSessionStore.getState().setNotice({
      id: 'err-1',
      kind: 'error',
      title: 'No se pudo guardar la sesión',
      subtitle: 'Fallo DB simulado',
    });
    expect(usePomodoroSessionStore.getState().status).toBe('paused');
    expect(usePomodoroSessionStore.getState().notice?.kind).toBe('error');

    // Retry succeeds -> commitPartialSession transitions to idle and sets saved_partial notice
    usePomodoroSessionStore.getState().commitPartialSession(snap!.elapsedMinutes);
    expect(usePomodoroSessionStore.getState().status).toBe('idle');
    expect(usePomodoroSessionStore.getState().notice?.kind).toBe('saved_partial');

    // A sleep-gap jump (> POMODORO_SLEEP_GAP_MS without ticks) must clamp to pre-sleep elapsed time.
    resetPomodoroStoreForTest();
    usePomodoroSessionStore.getState().start();
    const sleepStart = usePomodoroSessionStore.getState().lastTickMs!;
    expect(usePomodoroSessionStore.getState().tick(sleepStart + 65_000)).toBe(null);
    const sleepSnap = usePomodoroSessionStore
      .getState()
      .preparePartialSession(sleepStart + 3 * 60 * 60 * 1000);
    expect(sleepSnap?.payload.duration_seconds).toBe(65);

    resetPomodoroStoreForTest();
  });
});

describe('NoteAutosaveQueue per-note serialization and recovery', () => {
  test('serializes concurrent flushes per note and coalesces mid-flight edits', async () => {
    const started: string[] = [];
    const statuses: NoteAutosaveStatus[] = [];
    let releaseFirst: (() => void) | null = null;

    const queue = new NoteAutosaveQueue({
      persist: async (_noteId, patch) => {
        const label = patch.content ?? '';
        started.push(label);
        if (label === 'v1') {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
      onStatusChange: (status) => statuses.push(status),
    });

    queue.enqueue('note-1', { content: 'v1' });
    const firstFlush = queue.flushAll();
    expect(started).toEqual(['v1']);

    // Rapid edits while v1 is still writing + concurrent flushAll() call
    queue.enqueue('note-1', { content: 'v2' });
    queue.enqueue('note-1', { content: 'v3' });
    const secondFlush = queue.flushAll();

    // Second write MUST NOT begin while v1 is in flight
    expect(started).toEqual(['v1']);

    releaseFirst!();
    await Promise.all([firstFlush, secondFlush]);

    // Coalesced v2+v3 ran strictly sequentially after v1
    expect(started).toEqual(['v1', 'v3']);
    expect(queue.hasPendingWork()).toBe(false);
    expect(queue.getNoteStatus('note-1')).toBe('saved');
    expect(statuses[statuses.length - 1]).toBe('saved');
  });

  test('preserves failed patch merged with newer edits and succeeds on retry', async () => {
    let shouldFail = true;
    const persisted: Array<{ title?: string; content?: string }> = [];

    const queue = new NoteAutosaveQueue({
      persist: async (_noteId, patch) => {
        if (shouldFail) {
          throw new Error('SQLite busy');
        }
        persisted.push(patch);
      },
    });

    queue.enqueue('note-1', { title: 'Título', content: 'borrador 1' });
    await queue.flushAll();

    expect(queue.getNoteStatus('note-1')).toBe('error');
    expect(queue.getPendingPatch('note-1')).toEqual({
      title: 'Título',
      content: 'borrador 1',
    });

    // User edits content before clicking Retry; title from failed patch must remain intact
    queue.enqueue('note-1', { content: 'borrador 2' });
    shouldFail = false;
    await queue.flushAll();

    expect(persisted).toEqual([{ title: 'Título', content: 'borrador 2' }]);
    expect(queue.getNoteStatus('note-1')).toBe('saved');
  });

  test('discardAndWait cancels pending writes and waits for in-flight write before returning', async () => {
    let inFlightFinished = false;
    let resolveInFlight: (() => void) | null = null;
    const persisted: string[] = [];

    const queue = new NoteAutosaveQueue({
      persist: async (_noteId, patch) => {
        persisted.push(patch.content ?? '');
        await new Promise<void>((resolve) => {
          resolveInFlight = resolve;
        });
        inFlightFinished = true;
      },
    });

    queue.enqueue('note-del', { content: 'in-flight' });
    const flushPromise = queue.flushAll();
    queue.enqueue('note-del', { content: 'should-be-discarded' });

    const discardPromise = queue.discardAndWait('note-del');
    expect(inFlightFinished).toBe(false);

    resolveInFlight!();
    await Promise.all([discardPromise, flushPromise]);

    expect(inFlightFinished).toBe(true);
    expect(persisted).toEqual(['in-flight']);
    expect(queue.hasPendingWork()).toBe(false);
  });
});

describe('Release latest.json deterministic manifest builder', () => {
  const sampleAssets = [
    {
      name: 'Librory_0.4.1_aarch64.dmg',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_aarch64.dmg',
    },
    {
      name: 'Librory_aarch64.app.tar.gz',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_aarch64.app.tar.gz',
    },
    {
      name: 'Librory_aarch64.app.tar.gz.sig',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_aarch64.app.tar.gz.sig',
    },
    {
      name: 'Librory_0.4.1_x64.dmg',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_x64.dmg',
    },
    {
      name: 'Librory_x64.app.tar.gz',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_x64.app.tar.gz',
    },
    {
      name: 'Librory_x64.app.tar.gz.sig',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_x64.app.tar.gz.sig',
    },
    {
      name: 'Librory_0.4.1_amd64.AppImage',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_amd64.AppImage',
    },
    {
      name: 'Librory_0.4.1_amd64.AppImage.sig',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_amd64.AppImage.sig',
    },
    {
      name: 'Librory_0.4.1_amd64.deb',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_amd64.deb',
    },
    {
      name: 'Librory_0.4.1_amd64.deb.sig',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_amd64.deb.sig',
    },
    {
      name: 'Librory-0.4.1-1.x86_64.rpm',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory-0.4.1-1.x86_64.rpm',
    },
    {
      name: 'Librory-0.4.1-1.x86_64.rpm.sig',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory-0.4.1-1.x86_64.rpm.sig',
    },
    {
      name: 'Librory_0.4.1_x64_en-US.msi',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_x64_en-US.msi',
    },
    {
      name: 'Librory_0.4.1_x64_en-US.msi.sig',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_x64_en-US.msi.sig',
    },
    {
      name: 'Librory_0.4.1_x64-setup.exe',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_x64-setup.exe',
    },
    {
      name: 'Librory_0.4.1_x64-setup.exe.sig',
      browser_download_url:
        'https://github.com/Mattlo9/Librory/releases/download/untagged-abc123/Librory_0.4.1_x64-setup.exe.sig',
    },
  ];

  const sampleSigs: Record<string, string> = {
    'Librory_aarch64.app.tar.gz.sig': 'sig-darwin-arm64',
    'Librory_x64.app.tar.gz.sig': 'sig-darwin-x64',
    'Librory_0.4.1_amd64.AppImage.sig': 'sig-linux-appimage',
    'Librory_0.4.1_amd64.deb.sig': 'sig-linux-deb',
    'Librory-0.4.1-1.x86_64.rpm.sig': 'sig-linux-rpm',
    'Librory_0.4.1_x64_en-US.msi.sig': 'sig-win-msi',
    'Librory_0.4.1_x64-setup.exe.sig': 'sig-win-nsis',
  };

  test('builds all 11 platform keys, rewrites untagged URLs, and verifies signatures', () => {
    const manifest = buildLatestJsonManifest({
      version: '0.4.1',
      tag: 'v0.4.1',
      pubDate: '2026-12-13T23:00:00.000Z',
      assets: sampleAssets,
      signaturesByName: sampleSigs,
    });

    expect(manifest.version).toBe('0.4.1');
    expect(new Set(Object.keys(manifest.platforms))).toEqual(
      new Set([
        'darwin-aarch64',
        'darwin-aarch64-app',
        'darwin-x86_64',
        'darwin-x86_64-app',
        'linux-x86_64',
        'linux-x86_64-appimage',
        'linux-x86_64-deb',
        'linux-x86_64-rpm',
        'windows-x86_64',
        'windows-x86_64-msi',
        'windows-x86_64-nsis',
      ]),
    );
    expect(manifest.platforms['windows-x86_64']).toEqual({
      signature: 'sig-win-msi',
      url: 'https://github.com/Mattlo9/Librory/releases/download/v0.4.1/Librory_0.4.1_x64_en-US.msi',
    });
    expect(manifest.platforms['darwin-aarch64']?.url).toBe(
      'https://github.com/Mattlo9/Librory/releases/download/v0.4.1/Librory_aarch64.app.tar.gz',
    );
  });

  test('fails if any required platform, signature, or version is missing or unresolved', () => {
    const withoutLinux = sampleAssets.filter((a) => !a.name.includes('AppImage'));
    expect(() =>
      buildLatestJsonManifest({
        version: '0.4.1',
        tag: 'v0.4.1',
        assets: withoutLinux,
        signaturesByName: sampleSigs,
      }),
    ).toThrow(/linux-x86_64/);

    expect(() =>
      buildLatestJsonManifest({
        version: '0.4.1',
        tag: 'v0.4.1',
        assets: sampleAssets,
        signaturesByName: { ...sampleSigs, 'Librory_x64.app.tar.gz.sig': '   ' },
      }),
    ).toThrow(/empty or missing/);

    expect(() =>
      buildLatestJsonManifest({
        version: '__VERSION__',
        tag: 'v0.4.1',
        assets: sampleAssets,
        signaturesByName: sampleSigs,
      }),
    ).toThrow(/__VERSION__/);
  });
});
