import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { formatBytes } from '@/features/settings/lib/formatBytes';
import { usePreferencesStore } from '@/store/preferencesStore';
import type { BackupInspectReport } from '@/types/domain';

function withHappyDom(fn: (win: Window) => Promise<void> | void) {
  return async () => {
    const win = new Window();
    const g = globalThis as unknown as Record<string, unknown>;
    const keys = [
      'window',
      'document',
      'HTMLElement',
      'Element',
      'SVGElement',
      'Node',
      'NodeFilter',
      'Event',
      'CustomEvent',
      'MouseEvent',
      'KeyboardEvent',
      'DocumentFragment',
      'MutationObserver',
      'getComputedStyle',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'IS_REACT_ACT_ENVIRONMENT',
    ] as const;
    const prev = new Map<string, PropertyDescriptor | undefined>();
    for (const k of keys) {
      prev.set(k, Object.getOwnPropertyDescriptor(g, k));
    }

    try {
      g.window = win;
      g.document = win.document;
      g.HTMLElement = win.HTMLElement;
      g.Element = win.Element;
      g.SVGElement = win.SVGElement;
      g.Node = win.Node;
      g.NodeFilter = win.NodeFilter;
      g.Event = win.Event;
      g.CustomEvent = win.CustomEvent;
      g.MouseEvent = win.MouseEvent;
      g.KeyboardEvent = win.KeyboardEvent;
      g.DocumentFragment = win.DocumentFragment;
      g.MutationObserver = win.MutationObserver;
      g.getComputedStyle = win.getComputedStyle.bind(win);
      g.requestAnimationFrame = win.requestAnimationFrame.bind(win);
      g.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
      g.IS_REACT_ACT_ENVIRONMENT = true;
      await fn(win);
    } finally {
      win.close();
      for (const k of keys) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(g, k, desc);
        else delete g[k];
      }
    }
  };
}

describe('formatBytes', () => {
  test('formats byte units cleanly and guards invalid numbers', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-1024)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.00 KB');
    expect(formatBytes(15 * 1024 * 1024)).toBe('15.0 MB');
    expect(formatBytes(250 * 1024 * 1024)).toBe('250 MB');
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe('2.50 GB');
  });
});

describe('RestoreBackupDialog', () => {
  test(
    'renders full inspection details, warnings, error message, and triggers callbacks',
    withHappyDom(async (win) => {
      const { RestoreBackupDialog } = await import(
        '@/features/settings/components/RestoreBackupDialog'
      );

      const report: BackupInspectReport = {
        restoreToken: 'tok-123',
        sourceFilename: 'librory-full-backup-2026-12-23.zip',
        kind: 'sqlite_only',
        sizeBytes: 2_048_000,
        createdAt: '2026-12-23T12:00:00Z',
        appVersion: '0.5.0',
        schemaVersion: 10,
        counts: {
          items: 42,
          highlights: 180,
          notes: 15,
          flashcards: 64,
          shelves: 8,
          tags: 12,
          studySessions: 29,
          bookFiles: 0,
          coverFiles: 0,
        },
        warnings: ['Este archivo solo contiene la base de datos SQLite.'],
      };

      let confirmed = 0;
      let closed = 0;
      const container = win.document.createElement('div');
      win.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);

      await act(async () => {
        root.render(
          createElement(RestoreBackupDialog, {
            open: true,
            report,
            isPending: false,
            errorMessage: 'Error simulado',
            onOpenChange: (next) => {
              if (!next) closed += 1;
            },
            onConfirm: () => {
              confirmed += 1;
            },
          }),
        );
      });

      const bodyText = win.document.body.textContent ?? '';
      expect(bodyText).toContain('librory-full-backup-2026-12-23.zip');
      expect(bodyText).toContain('Solo SQLite (.db)');
      expect(bodyText).toContain('esquema v10');
      expect(bodyText).toContain('42');
      expect(bodyText).toContain('180');
      expect(bodyText).toContain(
        'Este archivo solo contiene la base de datos SQLite.',
      );
      expect(bodyText).toContain('Error simulado');

      const buttons = Array.from(win.document.body.querySelectorAll('button'));
      const confirmBtn = buttons.find((b) =>
        b.textContent?.includes('Restaurar biblioteca'),
      );
      const cancelBtn = buttons.find((b) =>
        b.textContent?.includes('Cancelar'),
      );
      expect(confirmBtn).not.toBeUndefined();
      expect(cancelBtn).not.toBeUndefined();

      await act(async () => {
        confirmBtn?.dispatchEvent(
          new win.MouseEvent('click', { bubbles: true }),
        );
        cancelBtn?.dispatchEvent(
          new win.MouseEvent('click', { bubbles: true }),
        );
      });

      expect(confirmed).toBe(1);
      expect(closed).toBe(1);

      await act(async () => {
        root.unmount();
      });
    }),
  );
});

describe('Settings preference sections', () => {
  test(
    'AppearanceSettingsSection and PomodoroSettingsSection update preferences store',
    withHappyDom(async (win) => {
      const { AppearanceSettingsSection } = await import(
        '@/features/settings/components/AppearanceSettingsSection'
      );
      const { PomodoroSettingsSection } = await import(
        '@/features/settings/components/PomodoroSettingsSection'
      );
      const container = win.document.createElement('div');
      win.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);

      const prevState = usePreferencesStore.getState();
      const prevSnapshot = {
        groupByShelf: prevState.groupByShelf,
        sortBy: prevState.sortBy,
        focusMinutes: prevState.focusMinutes,
        shortBreakMinutes: prevState.shortBreakMinutes,
        longBreakMinutes: prevState.longBreakMinutes,
        soundEnabled: prevState.soundEnabled,
        autoStartNext: prevState.autoStartNext,
      };
      usePreferencesStore.setState({
        groupByShelf: true,
        sortBy: 'created_desc',
        focusMinutes: 25,
        shortBreakMinutes: 5,
        longBreakMinutes: 15,
        soundEnabled: true,
        autoStartNext: false,
      });

      try {
        await act(async () => {
          root.render(
            createElement(
              'div',
              null,
              createElement(AppearanceSettingsSection),
              createElement(PomodoroSettingsSection),
            ),
          );
        });

        const sortSelect = container.querySelector('#settings-sort-select');
        expect(sortSelect).not.toBeNull();

        await act(async () => {
          if (sortSelect) {
            (sortSelect as unknown as HTMLSelectElement).value = 'title_asc';
            sortSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
          }
        });
        expect(usePreferencesStore.getState().sortBy).toBe('title_asc');

        const presetBtn = Array.from(container.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === '50 / 10',
        );
        expect(presetBtn).not.toBeUndefined();

        await act(async () => {
          presetBtn?.dispatchEvent(
            new win.MouseEvent('click', { bubbles: true }),
          );
        });
        expect(usePreferencesStore.getState().focusMinutes).toBe(50);
        expect(usePreferencesStore.getState().shortBreakMinutes).toBe(10);
        expect(usePreferencesStore.getState().longBreakMinutes).toBe(20);

        await act(async () => {
          root.unmount();
        });
      } finally {
        usePreferencesStore.setState(prevSnapshot);
      }
    }),
  );
});
