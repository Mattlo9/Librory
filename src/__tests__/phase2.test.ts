import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  ALT_SHORTCUT_TO_SECTION,
  isSecondarySection,
  SECTION_REGISTRY,
} from '@/app/sections';
import {
  __resetPomodoroSoundForTest,
  playPomodoroChime,
} from '@/features/pomodoro/lib/pomodoroSound';
import {
  ALL_RESETTABLE_STORAGE_KEYS,
  LEGACY_POMODORO_STORAGE_KEY,
  LEGACY_UI_STORAGE_KEY,
  PREFS_STORAGE_KEY,
} from '@/lib/storageKeys';
import { queryKeys } from '@/query/keys';

function installSpyStorage(initialEntries: Record<string, string> = {}) {
  const backing = new Map<string, string>(Object.entries(initialEntries));
  let setItemCalls = 0;

  const storage: Storage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      setItemCalls += 1;
      backing.set(k, v);
    },
    removeItem: (k: string) => {
      backing.delete(k);
    },
    clear: () => backing.clear(),
    key: (idx: number) => Array.from(backing.keys())[idx] ?? null,
    get length() {
      return backing.size;
    },
  };

  return {
    storage,
    backing,
    getSetItemCalls: () => setItemCalls,
    resetSetItemCalls: () => {
      setItemCalls = 0;
    },
  };
}

describe('Phase 2 state split & zero-churn hot paths', () => {
  test('100 Pomodoro tick() calls and 50 contentSearchQuery updates emit zero localStorage writes', async () => {
    const g = globalThis as unknown as {
      localStorage?: Storage;
      window?: { localStorage: Storage };
    };
    const prevLocalStorage = Object.getOwnPropertyDescriptor(g, 'localStorage');
    const prevWindow = Object.getOwnPropertyDescriptor(g, 'window');

    const spy = installSpyStorage();
    g.localStorage = spy.storage;
    g.window = { localStorage: spy.storage };

    try {
      const { usePreferencesStore } = await import('@/store/preferencesStore');
      await usePreferencesStore.persist.rehydrate();
      const { usePomodoroSessionStore } = await import(
        '@/store/pomodoroSessionStore'
      );
      const { useNavigationStore } = await import('@/store/navigationStore');

      const pomo = usePomodoroSessionStore.getState();
      pomo.reset();
      pomo.selectPhase('focus');
      pomo.start();
      const t0 = usePomodoroSessionStore.getState().lastTickMs ?? Date.now();

      spy.resetSetItemCalls();

      for (let i = 1; i <= 100; i += 1) {
        usePomodoroSessionStore.getState().tick(t0 + i * 1000);
      }

      for (let i = 0; i < 50; i += 1) {
        const nav = useNavigationStore.getState();
        nav.setContentSearchQuery(`consulta-${i}`);
        nav.setContentSearchItemId(i % 2 === 0 ? 'book-1' : null);
      }

      expect(spy.getSetItemCalls()).toBe(0);

      usePomodoroSessionStore.getState().reset();
      useNavigationStore.getState().setContentSearchQuery('');
      useNavigationStore.getState().setContentSearchItemId(null);
    } finally {
      const { usePreferencesStore } = await import('@/store/preferencesStore');
      usePreferencesStore.setState({
        coverSize: 158,
        listCoverSize: 56,
        viewMode: 'grid',
        sortBy: 'created_desc',
        groupByShelf: true,
        theme: 'dark',
        sidebarOpen: true,
        expandedShelfIds: {},
        tagsExpanded: true,
        focusMinutes: 25,
        shortBreakMinutes: 5,
        longBreakMinutes: 15,
        cyclesBeforeLongBreak: 4,
        soundEnabled: true,
        autoStartNext: false,
        linkedItemId: null,
        linkedItemTitle: null,
      });
      if (prevLocalStorage) {
        Object.defineProperty(g, 'localStorage', prevLocalStorage);
      } else {
        delete g.localStorage;
      }
      if (prevWindow) {
        Object.defineProperty(g, 'window', prevWindow);
      } else {
        delete g.window;
      }
    }
  });

  test('migrates legacy ui/pomodoro keys into librory-prefs-v1 with SEC-21 bounds & shelf pruning', async () => {
    const g = globalThis as unknown as {
      localStorage?: Storage;
      window?: { localStorage: Storage };
    };
    const prevLocalStorage = Object.getOwnPropertyDescriptor(g, 'localStorage');
    const prevWindow = Object.getOwnPropertyDescriptor(g, 'window');

    const rawExpanded: Record<string, boolean> = {
      'shelf-valid': false,
      constructor: false,
      prototype: false,
      [`too-long-${'x'.repeat(85)}`]: true,
    };
    Object.defineProperty(rawExpanded, '__proto__', {
      value: false,
      enumerable: true,
      configurable: true,
    });
    for (let i = 0; i < 2050; i += 1) {
      rawExpanded[`extra-${i}`] = i % 2 === 0;
    }

    const spy = installSpyStorage({
      [LEGACY_UI_STORAGE_KEY]: JSON.stringify({
        state: {
          coverSize: 204,
          theme: 'light',
          expandedShelfIds: rawExpanded,
        },
        version: 1,
      }),
      [LEGACY_POMODORO_STORAGE_KEY]: JSON.stringify({
        state: {
          focusMinutes: 50,
          soundEnabled: false,
        },
        version: 1,
      }),
    });

    g.localStorage = spy.storage;
    g.window = { localStorage: spy.storage };

    try {
      const { usePreferencesStore } = await import('@/store/preferencesStore');
      await usePreferencesStore.persist.rehydrate();

      const prefs = usePreferencesStore.getState();
      expect(prefs.coverSize).toBe(204);
      expect(prefs.theme).toBe('light');
      expect(prefs.focusMinutes).toBe(50);
      expect(prefs.soundEnabled).toBe(false);

      const expandedKeys = Object.keys(prefs.expandedShelfIds);
      expect(expandedKeys.length).toBeLessThanOrEqual(2000);
      expect(prefs.expandedShelfIds['shelf-valid']).toBe(false);
      expect(Object.hasOwn(prefs.expandedShelfIds, '__proto__')).toBe(false);
      expect(Object.hasOwn(prefs.expandedShelfIds, 'constructor')).toBe(false);
      expect(Object.hasOwn(prefs.expandedShelfIds, 'prototype')).toBe(false);

      prefs.removeExpandedShelfId('shelf-valid');
      expect(usePreferencesStore.getState().expandedShelfIds['shelf-valid']).toBe(
        undefined,
      );

      usePreferencesStore.getState().setShelfExpanded('shelf-keep', false);
      usePreferencesStore.getState().setShelfExpanded('shelf-drop', true);
      usePreferencesStore.getState().pruneExpandedShelfIds(['shelf-keep']);
      expect(usePreferencesStore.getState().expandedShelfIds).toEqual({
        'shelf-keep': false,
      });

      expect(PREFS_STORAGE_KEY).toBe('librory-prefs-v1');
      expect(ALL_RESETTABLE_STORAGE_KEYS).toContain(PREFS_STORAGE_KEY);
      expect(ALL_RESETTABLE_STORAGE_KEYS).toContain(LEGACY_UI_STORAGE_KEY);
      expect(ALL_RESETTABLE_STORAGE_KEYS).toContain(LEGACY_POMODORO_STORAGE_KEY);
      expect(ALL_RESETTABLE_STORAGE_KEYS).toContain('librory-reader-workspace-v1');
      expect(ALL_RESETTABLE_STORAGE_KEYS.length).toBe(7);
    } finally {
      const { usePreferencesStore } = await import('@/store/preferencesStore');
      usePreferencesStore.setState({
        coverSize: 158,
        listCoverSize: 56,
        viewMode: 'grid',
        sortBy: 'created_desc',
        groupByShelf: true,
        theme: 'dark',
        sidebarOpen: true,
        expandedShelfIds: {},
        tagsExpanded: true,
        focusMinutes: 25,
        shortBreakMinutes: 5,
        longBreakMinutes: 15,
        cyclesBeforeLongBreak: 4,
        soundEnabled: true,
        autoStartNext: false,
        linkedItemId: null,
        linkedItemTitle: null,
      });
      if (prevLocalStorage) {
        Object.defineProperty(g, 'localStorage', prevLocalStorage);
      } else {
        delete g.localStorage;
      }
      if (prevWindow) {
        Object.defineProperty(g, 'window', prevWindow);
      } else {
        delete g.window;
      }
    }
  });
});

describe('Phase 2 navigation SSOT & query key contracts', () => {
  test('SECTION_REGISTRY and ALT_SHORTCUT_TO_SECTION cover 1..9 and 0 consistently', () => {
    expect(SECTION_REGISTRY.length).toBe(10);
    const ids = new Set(SECTION_REGISTRY.map((s) => s.id));
    const keys = new Set(SECTION_REGISTRY.map((s) => s.shortcutKey));
    expect(ids.size).toBe(10);
    expect(keys.size).toBe(10);

    for (const entry of SECTION_REGISTRY) {
      expect(ALT_SHORTCUT_TO_SECTION[entry.shortcutKey]).toBe(entry.id);
    }

    expect(isSecondarySection('highlights')).toBe(true);
    expect(isSecondarySection('notes')).toBe(true);
    expect(isSecondarySection('stats')).toBe(true);
    expect(isSecondarySection('review')).toBe(true);
    expect(isSecondarySection('search')).toBe(true);
    expect(isSecondarySection('settings')).toBe(true);
    expect(isSecondarySection('all')).toBe(false);
    expect(isSecondarySection({ kind: 'shelf', shelfId: 's1' })).toBe(false);
  });

  test('queryKeys produce deterministic cache tuple shapes', () => {
    expect(queryKeys.navCounts('2026-12-14')).toEqual([
      'library',
      'nav-counts',
      '2026-12-14',
    ]);
    expect(
      queryKeys.items('all', 'book', 'reading', 'created_desc', ['s1']),
    ).toEqual(['library', 'items', 'all', 'book', 'reading', 'created_desc', ['s1']]);
    expect(queryKeys.searchHighlightsFts('epistemologia', 'amber', null, 200)).toEqual([
      'library',
      'search-highlights-fts',
      'epistemologia',
      'amber',
      'all',
      200,
    ]);
  });
});

describe('Phase 2 SQLite migration 009 schema & trigger guarantees', () => {
  test('drops redundant indexes, adds Phase 2 indexes, backfills finished_at, and enforces SM-2 bounds', async () => {
    const db = new Database(':memory:');
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA recursive_triggers = ON;
      PRAGMA trusted_schema = OFF;
    `);

    const preNineMigrations = [
      '001_initial_schema.sql',
      '002_add_favorites.sql',
      '003_add_study_sessions.sql',
      '004_add_notes.sql',
      '005_security_hardening.sql',
      '006_performance_indexes_and_fts.sql',
      '007_add_flashcards.sql',
      '008_add_book_content_fts.sql',
    ];

    for (const file of preNineMigrations) {
      const sql = await Bun.file(
        new URL(`../../src-tauri/migrations/${file}`, import.meta.url),
      ).text();
      db.exec(sql);
    }

    // Seed pre-009 finished & reading items with explicit updated_at timestamps
    db.query(
      `INSERT INTO items (id, title, author, status, file_path, file_format, created_at, updated_at)
       VALUES ('fin-1', 'Terminado Histórico', 'Autor', 'finished', 'books/fin.pdf', 'pdf', '2026-09-01T10:00:00Z', '2026-10-01T12:00:00Z')`,
    ).run();
    db.query(
      `INSERT INTO items (id, title, author, status, file_path, file_format, created_at, updated_at)
       VALUES ('read-1', 'Leyendo Actual', 'Autor', 'reading', 'books/read.pdf', 'pdf', '2026-10-02T10:00:00Z', '2026-10-03T12:00:00Z')`,
    ).run();

    const migration009Sql = await Bun.file(
      new URL(
        '../../src-tauri/migrations/009_phase2_schema_and_indexes.sql',
        import.meta.url,
      ),
    ).text();
    db.exec(migration009Sql);

    // Check backfill of items.finished_at
    const finRow = db
      .query(`SELECT finished_at FROM items WHERE id = 'fin-1'`)
      .get() as { finished_at: string | null } | null;
    const readRow = db
      .query(`SELECT finished_at FROM items WHERE id = 'read-1'`)
      .get() as { finished_at: string | null } | null;
    expect(finRow?.finished_at).toBe('2026-10-01T12:00:00Z');
    expect(readRow?.finished_at).toBeNull();

    // Check dropped vs created indexes
    const indexes = (
      db
        .query(`SELECT name FROM sqlite_master WHERE type = 'index'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    const indexSet = new Set(indexes);

    for (const dropped of [
      'idx_book_content_sections_item',
      'idx_study_sessions_phase_date',
      'idx_items_finished_updated_at',
      'idx_flashcards_updated_at',
      'idx_flashcard_reviews_date',
      'idx_notes_item_id',
    ]) {
      expect(indexSet.has(dropped)).toBe(false);
    }

    for (const created of [
      'idx_items_finished_at',
      'idx_items_local_books',
      'idx_study_sessions_focus_date',
      'idx_flashcard_reviews_date_rating',
      'idx_notes_item_pinned_updated',
      'idx_flashcards_list_order',
      'idx_flashcards_due_item',
    ]) {
      expect(indexSet.has(created)).toBe(true);
    }

    // Check SM-2 trigger caps <= 3650 interval_days and <= 3.5 ease_factor
    db.query(
      `INSERT INTO flashcards (id, front_markdown, due_date, interval_days, ease_factor)
       VALUES ('fc-ok', 'Front válido', '2026-12-14', 3650, 3.5)`,
    ).run();

    expect(() =>
      db
        .query(
          `INSERT INTO flashcards (id, front_markdown, due_date, interval_days, ease_factor)
           VALUES ('fc-bad-int', 'Front', '2026-12-14', 3651, 2.5)`,
        )
        .run(),
    ).toThrow(/interval_days/);

    expect(() =>
      db
        .query(
          `INSERT INTO flashcards (id, front_markdown, due_date, interval_days, ease_factor)
           VALUES ('fc-bad-ef', 'Front', '2026-12-14', 30, 3.51)`,
        )
        .run(),
    ).toThrow(/ease_factor/);

    expect(() =>
      db
        .query(
          `UPDATE flashcards SET interval_days = 4000 WHERE id = 'fc-ok'`,
        )
        .run(),
    ).toThrow(/interval_days/);

    expect(() =>
      db.query(`UPDATE flashcards SET ease_factor = 3.8 WHERE id = 'fc-ok'`).run(),
    ).toThrow(/ease_factor/);

    db.close();
  });
});

describe('Phase 2 pomodoroSound generation guard', () => {
  test('superseding chime cancels stale delayed suspend() callbacks', async () => {
    const g = globalThis as unknown as { window?: unknown };
    const prevWindow = Object.getOwnPropertyDescriptor(g, 'window');

    let suspendCalls = 0;
    let clearedTimers = 0;
    const scheduled = new Map<number, () => void>();
    let nextTimerId = 1;

    class FakeAudioContext {
      state: AudioContextState = 'running';
      currentTime = 10;
      destination = {};

      async resume() {
        this.state = 'running';
      }

      async suspend() {
        suspendCalls += 1;
        this.state = 'suspended';
      }

      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime: () => {} },
          connect: () => {},
          disconnect: () => {},
          start: () => {},
          stop: () => {},
          onended: null as (() => void) | null,
        };
      }

      createGain() {
        return {
          gain: {
            setValueAtTime: () => {},
            exponentialRampToValueAtTime: () => {},
          },
          connect: () => {},
          disconnect: () => {},
        };
      }
    }

    g.window = {
      AudioContext: FakeAudioContext,
      setTimeout: (fn: () => void) => {
        const id = nextTimerId++;
        scheduled.set(id, fn);
        return id;
      },
      clearTimeout: (id: number) => {
        if (scheduled.delete(id)) {
          clearedTimers += 1;
        }
      },
    };

    try {
      __resetPomodoroSoundForTest();

      await playPomodoroChime('focus_complete');
      expect(scheduled.size).toBe(1);
      const firstTimerEntry = scheduled.entries().next().value as [
        number,
        () => void,
      ];

      await playPomodoroChime('break_complete');
      expect(clearedTimers).toBe(1);
      expect(scheduled.size).toBe(1);

      // Even if an orphaned generation-1 timer callback fires directly, generation guard blocks suspend().
      firstTimerEntry[1]();
      expect(suspendCalls).toBe(0);

      // Firing the current active chime timer suspends cleanly once finished.
      const currentTimerEntry = scheduled.entries().next().value as [
        number,
        () => void,
      ];
      currentTimerEntry[1]();
      expect(suspendCalls).toBe(1);
    } finally {
      __resetPomodoroSoundForTest();
      if (prevWindow) {
        Object.defineProperty(g, 'window', prevWindow);
      } else {
        delete g.window;
      }
    }
  });
});
