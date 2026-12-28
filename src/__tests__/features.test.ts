import { describe, expect, test } from 'bun:test';
import { resolveSmartCoverFit } from '@/components/ui/cover-image';
import {
  buildEffectiveCoverPalette,
  formatCoverPreset,
  isValidCoverPreset,
  parseCoverPreset,
  resolveCoverPreset,
} from '@/lib/coverPresets';
import {
  COVER_PRESET_PALETTES,
  COVER_PRESET_STYLES,
  FEATURED_COVER_PRESETS,
} from '@/lib/coverPresetsCatalog';
import { computeCoverDrawRect } from '@/lib/imageEncoding';
import { parsePomodoroDurationInput } from '@/features/pomodoro/lib/formatTime';
import { collectDescendantShelfIds } from '@/lib/shelfTree';
import { decorateActivityBuckets } from '@/services/statsRepository';
import {
  computeHeatmapIntensity,
  decorateEvolutionBucket,
} from '@/services/studySessionRepository';
import { createDedupLocalStorage } from '@/store/persistStorage';
import type {
  ActivityBucketCount,
  Shelf,
  StudyEvolutionBucketRaw,
  StudyEvolutionGranularity,
} from '@/types/domain';

describe('Pomodoro inline duration parser', () => {
  test('parses plain minutes and clamps to bounds', () => {
    expect(parsePomodoroDurationInput('40', 1, 240)).toEqual({
      totalSeconds: 2400,
      preferenceMinutes: 40,
    });
    expect(parsePomodoroDurationInput('240', 1, 240)).toEqual({
      totalSeconds: 14400,
      preferenceMinutes: 240,
    });
    expect(parsePomodoroDurationInput('300', 1, 240)).toEqual({
      totalSeconds: 14400,
      preferenceMinutes: 240,
    });
    expect(parsePomodoroDurationInput('90', 1, 60)).toEqual({
      totalSeconds: 3600,
      preferenceMinutes: 60,
    });
  });

  test('parses MM:SS and H:MM:SS formats accurately', () => {
    expect(parsePomodoroDurationInput('45:30', 1, 240)).toEqual({
      totalSeconds: 2730,
      preferenceMinutes: 45,
    });
    expect(parsePomodoroDurationInput('1:30', 1, 240)).toEqual({
      totalSeconds: 90,
      preferenceMinutes: 1,
    });
    expect(parsePomodoroDurationInput('0:30', 1, 240)).toEqual({
      totalSeconds: 60,
      preferenceMinutes: 1,
    });
    expect(parsePomodoroDurationInput('1:30:00', 1, 240)).toEqual({
      totalSeconds: 5400,
      preferenceMinutes: 90,
    });
    expect(parsePomodoroDurationInput('2:15:30', 1, 240)).toEqual({
      totalSeconds: 8130,
      preferenceMinutes: 135,
    });
  });

  test('rejects invalid duration strings', () => {
    expect(parsePomodoroDurationInput('', 1, 240)).toBe(null);
    expect(parsePomodoroDurationInput('   ', 1, 240)).toBe(null);
    expect(parsePomodoroDurationInput('0', 1, 240)).toBe(null);
    expect(parsePomodoroDurationInput('-10', 1, 240)).toBe(null);
    expect(parsePomodoroDurationInput('abc', 1, 240)).toBe(null);
    expect(parsePomodoroDurationInput('10:75', 1, 240)).toBe(null);
    expect(parsePomodoroDurationInput('1:70:00', 1, 240)).toBe(null);
  });
});

describe('Pomodoro store custom duration behavior', () => {
  test('saves preference, supports 240 min ceiling, and preserves exact MM:SS on start()', async () => {
    const g = globalThis as unknown as {
      localStorage?: Storage;
      window?: { localStorage: Storage };
    };
    const installedMock = !g.localStorage && !g.window?.localStorage;
    if (installedMock) {
      const backing = new Map<string, string>();
      // Delegate to any later test's window.localStorage because Zustand persist
      // caches the storage reference once at module evaluation time.
      const delegatingStorage: Storage = {
        getItem: (k: string) => {
          const active = g.window?.localStorage;
          if (active && active !== delegatingStorage) return active.getItem(k);
          return backing.get(k) ?? null;
        },
        setItem: (k: string, v: string) => {
          const active = g.window?.localStorage;
          if (active && active !== delegatingStorage) active.setItem(k, v);
          else backing.set(k, v);
        },
        removeItem: (k: string) => {
          const active = g.window?.localStorage;
          if (active && active !== delegatingStorage) active.removeItem(k);
          else backing.delete(k);
        },
        clear: () => {
          const active = g.window?.localStorage;
          if (active && active !== delegatingStorage) active.clear();
          else backing.clear();
        },
        key: (idx: number) => {
          const active = g.window?.localStorage;
          if (active && active !== delegatingStorage) return active.key(idx);
          return Array.from(backing.keys())[idx] ?? null;
        },
        get length() {
          const active = g.window?.localStorage;
          if (active && active !== delegatingStorage) return active.length;
          return backing.size;
        },
      };
      g.localStorage = delegatingStorage;
      g.window = { localStorage: delegatingStorage };
    }

    const { usePomodoroSessionStore } = await import('@/store/pomodoroSessionStore');
    const { usePreferencesStore } = await import('@/store/preferencesStore');
    const store = usePomodoroSessionStore.getState();

    store.reset();
    store.selectPhase('focus');

    // Exact MM:SS (45:30 = 2730s) updates focusMinutes=45 and preserves 2730s on start()
    usePomodoroSessionStore.getState().setCustomPhaseDuration(2730);
    expect(usePomodoroSessionStore.getState().plannedSeconds).toBe(2730);
    expect(usePomodoroSessionStore.getState().remainingSeconds).toBe(2730);
    expect(usePreferencesStore.getState().focusMinutes).toBe(45);

    usePomodoroSessionStore.getState().start();
    expect(usePomodoroSessionStore.getState().status).toBe('running');
    expect(usePomodoroSessionStore.getState().plannedSeconds).toBe(2730);

    // Ignored while running
    usePomodoroSessionStore.getState().setCustomPhaseDuration(600);
    expect(usePomodoroSessionStore.getState().plannedSeconds).toBe(2730);

    // Ceiling up to 240 min when idle
    usePomodoroSessionStore.getState().reset();
    usePomodoroSessionStore.getState().setCustomPhaseDuration(240 * 60);
    expect(usePreferencesStore.getState().focusMinutes).toBe(240);
    expect(usePomodoroSessionStore.getState().plannedSeconds).toBe(14400);

    usePomodoroSessionStore.getState().setCustomPhaseDuration(300 * 60);
    expect(usePreferencesStore.getState().focusMinutes).toBe(240);
    expect(usePomodoroSessionStore.getState().plannedSeconds).toBe(14400);

    // Short break phase custom duration
    usePomodoroSessionStore.getState().selectPhase('short_break');
    usePomodoroSessionStore.getState().setCustomPhaseDuration(90 * 60);
    expect(usePreferencesStore.getState().shortBreakMinutes).toBe(60);
    expect(usePomodoroSessionStore.getState().plannedSeconds).toBe(3600);

    // Restore clean idle focus state
    usePomodoroSessionStore.getState().selectPhase('focus');
    usePomodoroSessionStore.getState().updateSettings({ focusMinutes: 25, shortBreakMinutes: 5 });

    // Also validate preferencesStore cover size (list) clamping
    usePreferencesStore.getState().setListCoverSize(999);
    expect(usePreferencesStore.getState().listCoverSize).toBe(104);
    usePreferencesStore.getState().setListCoverSize(10);
    expect(usePreferencesStore.getState().listCoverSize).toBe(36);
    usePreferencesStore.getState().setListCoverSize(Number.NaN);
    expect(usePreferencesStore.getState().listCoverSize).toBe(36);
    usePreferencesStore.getState().setListCoverSize(56);

    if (installedMock) {
      delete g.window;
      delete g.localStorage;
    }
  });
});

describe('Normalized 2:3 cover fitting, presets, and composition geometry', () => {
  test('picks fill for near-2:3 covers and contain-blur for wide/square/very tall covers', () => {
    expect(resolveSmartCoverFit(600, 900)).toBe('fill'); // 2:3
    expect(resolveSmartCoverFit(595, 842)).toBe('fill'); // A4 (0.706)
    expect(resolveSmartCoverFit(612, 792)).toBe('fill'); // US Letter (0.772)
    expect(resolveSmartCoverFit(1200, 900)).toBe('contain-blur'); // 4:3 slides
    expect(resolveSmartCoverFit(1000, 1000)).toBe('contain-blur'); // square
    expect(resolveSmartCoverFit(300, 1200)).toBe('contain-blur'); // ultra tall
    expect(resolveSmartCoverFit(0, 900)).toBe('fill');
    expect(resolveSmartCoverFit(600, Number.NaN)).toBe('fill');
  });

  test('validates, formats, and parses dynamic editorial cover presets strictly', () => {
    const key = formatCoverPreset('framed', 'crimson');
    expect(key).toBe('framed:crimson');
    expect(isValidCoverPreset(key)).toBe(true);
    expect(parseCoverPreset(key)).toEqual({ style: 'framed', palette: 'crimson' });
    expect(isValidCoverPreset('editorial:indigo')).toBe(true);
    expect(isValidCoverPreset('minimal:ivory')).toBe(true);
    expect(isValidCoverPreset('grid:sage')).toBe(true);
    expect(isValidCoverPreset('paper:amber')).toBe(true);
    expect(parseCoverPreset('unknown:indigo')).toBe(null);
    expect(parseCoverPreset('editorial:neon')).toBe(null);
    expect(parseCoverPreset('editorial:indigo:extra')).toBe(null);
    expect(parseCoverPreset('')).toBe(null);
    expect(parseCoverPreset(null)).toBe(null);
  });

  test('supports all 15 illustrated & classic cover styles, extended v2 JSON options, and contrast palettes', () => {
    expect(COVER_PRESET_STYLES.length).toBe(15);
    expect(COVER_PRESET_PALETTES.length).toBe(15);
    expect(FEATURED_COVER_PRESETS.length).toBe(8);

    // Illustrated styles serialize compactly when options match style defaults
    expect(formatCoverPreset('orbit', 'sand')).toBe('orbit:sand');
    expect(
      formatCoverPreset('manifesto', 'obsidian', { font: 'sans', pattern: 'diagonal', size: 'md' }),
    ).toBe('manifesto:obsidian');
    expect(formatCoverPreset('compass', 'cobalt', { align: 'center', font: 'serif' })).toBe(
      'compass:cobalt',
    );

    // Extended options serialize to v2 JSON and round-trip cleanly
    const rich = formatCoverPreset('collage', 'sand', {
      size: 'xl',
      font: 'mono',
      align: 'center',
      pattern: 'grid',
      bg: '#F4EFE3',
      accent: '#D97706',
      showAuthor: false,
      showBadge: false,
    });
    expect(rich.startsWith('{"v":2,')).toBe(true);
    expect(isValidCoverPreset(rich)).toBe(true);
    expect(parseCoverPreset(rich)).toEqual({
      style: 'collage',
      palette: 'sand',
      font: 'mono',
      size: 'xl',
      align: 'center',
      pattern: 'grid',
      bg: '#f4efe3',
      accent: '#d97706',
      showAuthor: false,
      showBadge: false,
    });

    const resolved = resolveCoverPreset('horizon:forest');
    expect(resolved).toEqual({
      style: 'horizon',
      palette: 'forest',
      font: 'serif',
      size: 'md',
      align: 'left',
      pattern: 'none',
      showAuthor: true,
      showBadge: true,
    });

    // Featured cover presets are all valid
    for (const featured of FEATURED_COVER_PRESETS) {
      const encoded = formatCoverPreset(featured.style, featured.palette, featured.options);
      expect(isValidCoverPreset(encoded)).toBe(true);
    }

    // Strict rejection of invalid v2 JSON payloads
    expect(parseCoverPreset('{"v":1,"style":"orbit","palette":"sand"}')).toBe(null);
    expect(parseCoverPreset('{"v":2,"style":"orbit","palette":"sand","size":"huge"}')).toBe(null);
    expect(parseCoverPreset('{"v":2,"style":"orbit","palette":"sand","bg":"red"}')).toBe(null);
    expect(parseCoverPreset('{"v":2,"style":"orbit","palette":"sand","extra":true}')).toBe(null);
    expect(parseCoverPreset('{"v":2,"style":"orbit","palette":"sand","showAuthor":"no"}')).toBe(
      null,
    );

    // Custom hex contrast palette derivation
    const darkDerived = buildEffectiveCoverPalette('ivory', '#121826', '#f59e0b');
    expect(darkDerived.isLight).toBe(false);
    expect(darkDerived.bg).toBe('#121826');
    expect(darkDerived.accent).toBe('#f59e0b');
    expect(darkDerived.ink).toBe('#f6f7fa');

    const lightDerived = buildEffectiveCoverPalette('obsidian', '#f8f5ec', '#c2410c');
    expect(lightDerived.isLight).toBe(true);
    expect(lightDerived.bg).toBe('#f8f5ec');
    expect(lightDerived.accent).toBe('#c2410c');
    expect(lightDerived.ink).toBe('#17171b');
  });

  test('computes fill and contain draw rectangles with clamped zoom and pan', () => {
    const fill = computeCoverDrawRect(1200, 900, 640, 960, {
      fitMode: 'fill',
      zoom: 1,
      offsetX: 1,
      offsetY: 0,
    });
    expect(fill.height).toBe(960);
    expect(fill.width).toBe(1280);
    expect(fill.x).toBe(0);
    expect(fill.y).toBe(0);

    const contain = computeCoverDrawRect(1200, 600, 640, 960, {
      fitMode: 'contain',
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
    });
    expect(contain.width).toBe(640);
    expect(contain.height).toBe(320);
    expect(contain.x).toBe(0);
    expect(contain.y).toBe(320);

    const zoomed = computeCoverDrawRect(640, 960, 640, 960, {
      fitMode: 'fill',
      zoom: 99,
      offsetX: -5,
      offsetY: 5,
    });
    expect(zoomed.width).toBe(1920); // clamped zoom = 3
    expect(zoomed.height).toBe(2880);
    expect(zoomed.x).toBe(-1280); // clamped offsetX = -1
    expect(zoomed.y).toBe(0); // clamped offsetY = +1
  });
});

describe('SQL-aggregated study & activity bucket decoration', () => {
  test('formats localized study evolution labels across all granularities', () => {
    const cases: Array<{
      granularity: StudyEvolutionGranularity;
      key: string;
    }> = [
      { granularity: 'day14', key: '2026-11-26' },
      { granularity: 'day30', key: '2026-11-26' },
      { granularity: 'week12', key: '2026-11-23' },
      { granularity: 'month12', key: '2026-11' },
      { granularity: 'year', key: '2026' },
    ];

    for (const entry of cases) {
      const raw: StudyEvolutionBucketRaw = {
        key: entry.key,
        focusSeconds: 1500,
        cumulativeSeconds: 3000,
        sessions: 2,
        isCurrentPeriod: true,
      };
      const decorated = decorateEvolutionBucket(raw, entry.granularity);
      expect(decorated.key).toBe(entry.key);
      expect(decorated.focusSeconds).toBe(1500);
      expect(decorated.cumulativeSeconds).toBe(3000);
      expect(decorated.sessions).toBe(2);
      expect(decorated.isCurrentPeriod).toBe(true);
      expect(decorated.label.length >= 2).toBe(true);
      expect(decorated.fullLabel.length >= 4).toBe(true);
      if (entry.granularity === 'year') {
        expect(decorated.fullLabel).toBe('Año 2026');
      }
      if (entry.granularity === 'week12') {
        expect(decorated.fullLabel).toContain('Semana del');
      }
    }
  });

  test('computes heatmap intensity tiers 0..4 and decorates activity buckets', () => {
    expect(computeHeatmapIntensity(0)).toBe(0);
    expect(computeHeatmapIntensity(1)).toBe(1);
    expect(computeHeatmapIntensity(14 * 60)).toBe(1);
    expect(computeHeatmapIntensity(15 * 60)).toBe(2);
    expect(computeHeatmapIntensity(45 * 60)).toBe(3);
    expect(computeHeatmapIntensity(90 * 60)).toBe(4);

    const rawDaily: ActivityBucketCount[] = [
      {
        key: '2026-11-26',
        addedCount: 2,
        finishedCount: 1,
        highlightsCount: 4,
        notesCount: 1,
      },
    ];
    const decorated7d = decorateActivityBuckets(rawDaily, '7d');
    expect(decorated7d.length).toBe(1);
    expect(decorated7d[0]?.addedCount).toBe(2);
    expect(decorated7d[0]?.fullLabel).toContain('2026');

    const decorated6m = decorateActivityBuckets(
      [
        {
          key: '2026-11',
          addedCount: 5,
          finishedCount: 2,
          highlightsCount: 10,
          notesCount: 3,
        },
      ],
      '6m',
    );
    expect(decorated6m[0]?.fullLabel).toContain('2026');
  });
});

function createCountingStorage() {
  const backing = new Map<string, string>();
  let setCalls = 0;
  const storage: Storage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      setCalls += 1;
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
    getSetCalls: () => setCalls,
  };
}

function makeShelf(id: string, parent_id: string | null): Shelf {
  return {
    id,
    name: id,
    parent_id,
    category: 'custom',
    sort_order: 0,
    created_at: '',
    updated_at: '',
  };
}

describe('Deduplicating lazy localStorage adapter (DATA-01)', () => {
  test('skips duplicate writes, isolates swapped mock storages, and syncs on remove/rehydrate', async () => {
    const g = globalThis as unknown as {
      localStorage?: Storage;
      window?: { localStorage: Storage };
    };
    const prevLocalStorage = g.localStorage;
    const prevWindow = g.window;

    try {
      const mockA = createCountingStorage();
      g.localStorage = mockA.storage;
      g.window = { localStorage: mockA.storage };

      const adapter = createDedupLocalStorage<{ count: number }>();

      adapter.setItem('test-key', { state: { count: 1 }, version: 1 });
      adapter.setItem('test-key', { state: { count: 1 }, version: 1 });
      expect(mockA.getSetCalls()).toBe(1);

      adapter.setItem('test-key', { state: { count: 2 }, version: 1 });
      expect(mockA.getSetCalls()).toBe(2);

      // Removing invalidates cache so writing the same value again persists.
      adapter.removeItem('test-key');
      adapter.setItem('test-key', { state: { count: 2 }, version: 1 });
      expect(mockA.getSetCalls()).toBe(3);

      // Swapping global mock storage uses a fresh WeakMap entry with zero collision.
      const mockB = createCountingStorage();
      mockB.backing.set('test-key', JSON.stringify({ state: { count: 99 }, version: 1 }));
      g.localStorage = mockB.storage;
      g.window = { localStorage: mockB.storage };

      const hydrated = adapter.getItem('test-key');
      expect(hydrated).toEqual({ state: { count: 99 }, version: 1 });
      // Identical payload after getItem skips redundant write.
      adapter.setItem('test-key', { state: { count: 99 }, version: 1 });
      expect(mockB.getSetCalls()).toBe(0);
      // Changed payload writes cleanly to mockB.
      adapter.setItem('test-key', { state: { count: 100 }, version: 1 });
      expect(mockB.getSetCalls()).toBe(1);

      // Works seamlessly with Zustand store persist.rehydrate() after storage swap.
      const mockC = createCountingStorage();
      mockC.backing.set(
        'librory-prefs-v1',
        JSON.stringify({ state: { coverSize: 180 }, version: 1 }),
      );
      g.localStorage = mockC.storage;
      g.window = { localStorage: mockC.storage };

      const { usePreferencesStore } = await import('@/store/preferencesStore');
      await usePreferencesStore.persist.rehydrate();
      expect(usePreferencesStore.getState().coverSize).toBe(180);

      const writesBeforeNoop = mockC.getSetCalls();
      usePreferencesStore.getState().setCoverSize(180);
      expect(mockC.getSetCalls()).toBe(writesBeforeNoop);

      // Coalesced write A -> B -> A must cancel pending overwrite B so flush persists A.
      const mockD = createCountingStorage();
      g.localStorage = mockD.storage;
      g.window = { localStorage: mockD.storage };
      const { createDedupLocalStorage: createDedup, flushDedupLocalStorageWrites: flushDedup } =
        await import('@/store/persistStorage');
      const coalesced = createDedup<{ count: number }>({ coalesceMs: 50 });
      const valA = { state: { count: 1 }, version: 1 };
      const valB = { state: { count: 2 }, version: 1 };
      coalesced.setItem('coal-key', valA);
      flushDedup();
      coalesced.setItem('coal-key', valB);
      coalesced.setItem('coal-key', valA);
      flushDedup();
      expect(JSON.parse(mockD.backing.get('coal-key') ?? '{}')).toEqual(valA);
    } finally {
      if (prevLocalStorage === undefined) delete g.localStorage;
      else g.localStorage = prevLocalStorage;
      if (prevWindow === undefined) delete g.window;
      else g.window = prevWindow;
    }
  });
});

describe('Shelf descendant BFS (DATA-04)', () => {
  test('collectDescendantShelfIds traverses deep trees and cycles in O(N)', () => {
    const shelves: Shelf[] = [
      makeShelf('root', null),
      makeShelf('a', 'root'),
      makeShelf('b', 'root'),
      makeShelf('a1', 'a'),
      makeShelf('a2', 'a'),
      makeShelf('a1_deep', 'a1'),
      makeShelf('other', null),
      // Corrupted cycle pointing back to root
      makeShelf('cycle', 'a1_deep'),
    ];
    // Inject cycle edge back from root -> cycle to validate cycle safety
    shelves[0] = makeShelf('root', 'cycle');

    const descendants = collectDescendantShelfIds(shelves, 'root');
    expect(new Set(descendants)).toEqual(
      new Set(['root', 'a', 'b', 'a1', 'a2', 'a1_deep', 'cycle']),
    );
    expect(descendants).not.toContain('other');
  });
});
