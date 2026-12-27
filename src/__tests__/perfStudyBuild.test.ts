import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import {
  INLINE_TOKEN_REGEX,
  MarkdownPreview,
} from '@/components/ui/markdown-preview';
import { filterWikilinkSuggestions } from '@/features/notes/lib/wikilinkAutocomplete';
import type { PomodoroBookOption } from '@/types/domain';

interface SmokeDistSummary {
  entryJsBytes: number;
  entryCssBytes: number;
  initialJsBytes: number;
  fontPreloadCount: number;
}

const smokeDistModule = (await import(
  new URL('../../scripts/smoke-dist.mjs', import.meta.url).href
)) as {
  verifyDistBundle: (
    distDir: string,
    mode?: 'windows' | 'unix' | 'generic',
    budgetOverrides?: Partial<{
      maxEntryJsBytes: number;
      maxEntryCssBytes: number;
      maxInitialJsBytes: number;
    }>,
  ) => SmokeDistSummary;
};
const { verifyDistBundle } = smokeDistModule;

const THEME_INIT_SOURCE = readFileSync(
  new URL('../../public/theme-init.js', import.meta.url),
  'utf8',
);

function runThemeInit(
  storageEntries: Record<string, string>,
  prefersDark = true,
): { hasDarkClass: boolean; colorScheme: string } {
  const win = new Window();
  try {
    const backing = new Map(Object.entries(storageEntries));
    const mockStorage = {
      getItem: (k: string) => backing.get(k) ?? null,
    };
    const mockWindow = {
      localStorage: mockStorage,
      matchMedia: () => ({ matches: prefersDark }),
    };
    const runner = new Function('window', 'document', THEME_INIT_SOURCE) as (
      w: typeof mockWindow,
      d: typeof win.document,
    ) => void;
    runner(mockWindow, win.document);
    return {
      hasDarkClass: win.document.documentElement.classList.contains('dark'),
      colorScheme: win.document.documentElement.style.colorScheme,
    };
  } finally {
    win.close();
  }
}

function makeTempDist(options: {
  entryJs?: string;
  entryJsSize?: number;
  entryCssSize?: number;
  extraPreloadJs?: { name: string; size: number };
  fontPreloadHref?: string;
  createFontAsset?: boolean;
  workerName?: string;
}): string {
  const root = mkdtempSync(path.join(tmpdir(), 'librory-smoke-'));
  const assetsDir = path.join(root, 'assets');
  mkdirSync(assetsDir, { recursive: true });

  const entryJsName = options.entryJs ?? 'index-abc123.js';
  const entryCssName = 'index-def456.css';
  const workerName = options.workerName ?? 'embedpdf-worker-win.js';

  writeFileSync(
    path.join(assetsDir, entryJsName),
    Buffer.alloc(options.entryJsSize ?? 1024),
  );
  writeFileSync(
    path.join(assetsDir, entryCssName),
    Buffer.alloc(options.entryCssSize ?? 512),
  );
  writeFileSync(path.join(assetsDir, 'pdfium-abc.wasm'), Buffer.alloc(128));
  writeFileSync(path.join(assetsDir, workerName), Buffer.alloc(128));

  const tags: string[] = [];
  if (options.extraPreloadJs) {
    writeFileSync(
      path.join(assetsDir, options.extraPreloadJs.name),
      Buffer.alloc(options.extraPreloadJs.size),
    );
    tags.push(
      `<link rel="modulepreload" crossorigin href="/assets/${options.extraPreloadJs.name}">`,
    );
  }
  if (options.fontPreloadHref) {
    tags.push(
      `<link rel="preload" as="font" type="font/woff2" crossorigin href="${options.fontPreloadHref}">`,
    );
    if (options.createFontAsset !== false) {
      const rel = options.fontPreloadHref.replace(/^\//, '');
      const abs = path.join(root, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, Buffer.alloc(64));
    }
  }

  writeFileSync(
    path.join(root, 'index.html'),
    `<!doctype html><html><head>${tags.join('')}<link rel="stylesheet" href="/assets/${entryCssName}"></head><body><script type="module" src="/assets/${entryJsName}"></script></body></html>`,
  );

  return root;
}

describe('MarkdownPreview ReDoS fix and memoized blocks', () => {
  test('INLINE_TOKEN_REGEX handles adversarial unclosed links in <20ms without exponential backtracking', () => {
    const cases = [
      `[label](${'a'.repeat(40)}`,
      `[label](${'('.repeat(40)}`,
      `[label](${'(ab)'.repeat(30)}`,
      `[label](${'a(b)'.repeat(25)}!`,
    ];

    const start = performance.now();
    for (const sample of cases) {
      const matches = Array.from(sample.matchAll(INLINE_TOKEN_REGEX));
      expect(matches.length).toBe(0);
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(20);

    // Balanced parentheses inside valid links continue to match cleanly.
    const valid = 'Ver [Java](https://es.wikipedia.org/wiki/Java_(lenguaje)) aquí.';
    const matched = Array.from(valid.matchAll(INLINE_TOKEN_REGEX)).map((m) => m[0]);
    expect(matched).toEqual(['[Java](https://es.wikipedia.org/wiki/Java_(lenguaje))']);
  });

  test('renders multi-block markdown and updates edited paragraph while keeping checklist indices accurate', async () => {
    const win = new Window();
    const g = globalThis as unknown as Record<string, unknown>;
    const keys = [
      'window',
      'document',
      'HTMLElement',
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
      g.IS_REACT_ACT_ENVIRONMENT = true;

      const toggled: Array<{ lineIndex: number; checked: boolean }> = [];
      const container = win.document.createElement('div');
      win.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);

      const contentV1 = [
        '# Título',
        '',
        'Primer párrafo con **énfasis**.',
        '',
        '- [ ] Tarea uno',
        '- [x] Tarea dos',
      ].join('\n');

      await act(async () => {
        root.render(
          createElement(MarkdownPreview, {
            content: contentV1,
            variant: 'document',
            onToggleChecklist: (lineIndex, checked) => {
              toggled.push({ lineIndex, checked });
            },
          }),
        );
      });

      const firstParagraph = container.querySelector('p');
      expect(firstParagraph?.textContent).toBe('Primer párrafo con énfasis.');

      const contentV2 = [
        '# Título',
        '',
        'Primer párrafo con **énfasis**.',
        'Línea extra agregada.',
        '',
        '- [ ] Tarea uno',
        '- [x] Tarea dos',
      ].join('\n');

      await act(async () => {
        root.render(
          createElement(MarkdownPreview, {
            content: contentV2,
            variant: 'document',
            onToggleChecklist: (lineIndex, checked) => {
              toggled.push({ lineIndex, checked });
            },
          }),
        );
      });

      const checkboxes = Array.from(
        container.querySelectorAll('input[type="checkbox"]'),
      );
      expect(checkboxes.length).toBe(2);

      await act(async () => {
        checkboxes[0]?.dispatchEvent(
          new win.MouseEvent('click', { bubbles: true }),
        );
      });
      expect(toggled).toEqual([{ lineIndex: 5, checked: true }]);

      await act(async () => {
        root.unmount();
      });
    } finally {
      win.close();
      for (const k of keys) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(g, k, desc);
        else delete g[k];
      }
    }
  });
});

describe('public/theme-init.js cold-start theme resolution', () => {
  test('prefers librory-prefs-v1 over legacy librory-ui-v1', () => {
    const result = runThemeInit({
      'librory-prefs-v1': JSON.stringify({ state: { theme: 'light' } }),
      'librory-ui-v1': JSON.stringify({ state: { theme: 'dark' } }),
    });
    expect(result).toEqual({ hasDarkClass: false, colorScheme: 'light' });
  });

  test('falls back to legacy librory-ui-v1 when primary key is missing or invalid', () => {
    expect(
      runThemeInit({
        'librory-ui-v1': JSON.stringify({ state: { theme: 'light' } }),
      }),
    ).toEqual({ hasDarkClass: false, colorScheme: 'light' });

    expect(
      runThemeInit({
        'librory-prefs-v1': JSON.stringify({ state: { theme: 'bogus' } }),
        'librory-ui-v1': JSON.stringify({ state: { theme: 'light' } }),
      }),
    ).toEqual({ hasDarkClass: false, colorScheme: 'light' });

    expect(
      runThemeInit({
        'librory-prefs-v1': '{invalid-json',
      }),
    ).toEqual({ hasDarkClass: true, colorScheme: 'dark' });
  });

  test('resolves system theme using matchMedia and defaults to dark when empty', () => {
    expect(
      runThemeInit(
        { 'librory-prefs-v1': JSON.stringify({ state: { theme: 'system' } }) },
        false,
      ),
    ).toEqual({ hasDarkClass: false, colorScheme: 'light' });
    expect(
      runThemeInit(
        { 'librory-prefs-v1': JSON.stringify({ state: { theme: 'system' } }) },
        true,
      ),
    ).toEqual({ hasDarkClass: true, colorScheme: 'dark' });
    expect(runThemeInit({})).toEqual({
      hasDarkClass: true,
      colorScheme: 'dark',
    });
  });
});

describe('wikilinkAutocomplete WeakMap index parity', () => {
  test('produces identical results across repeated cached calls and fresh array instances', () => {
    const notes = [
      { id: 'n-self', title: 'Índice General', folder: 'Meta' },
      { id: 'n-1', title: 'Epistemología básica', folder: 'Filosofía' },
      { id: 'n-2', title: 'Arquitectura de información', folder: 'Diseño' },
      { id: 'n-3', title: 'Introducción a la epistemología', folder: 'Notas' },
    ];
    const books: PomodoroBookOption[] = [
      {
        id: 'b-1',
        title: 'Epistemología evolutiva',
        author: 'Karl Popper',
        status: 'reading',
      },
      {
        id: 'b-2',
        title: 'Crítica de la razón pura',
        author: 'Immanuel Kant',
        status: 'to_read',
      },
    ];

    const queries = ['', 'epistemologia', 'razon', 'diseno', 'arq', 'no-match'];
    for (const query of queries) {
      const cachedRun1 = filterWikilinkSuggestions({
        query,
        notes,
        books,
        excludeNoteId: 'n-self',
      });
      const cachedRun2 = filterWikilinkSuggestions({
        query,
        notes,
        books,
        excludeNoteId: 'n-self',
      });
      const freshRun = filterWikilinkSuggestions({
        query,
        notes: notes.map((n) => ({ ...n })),
        books: books.map((b) => ({ ...b })),
        excludeNoteId: 'n-self',
      });
      expect(cachedRun2).toEqual(cachedRun1);
      expect(freshRun).toEqual(cachedRun1);
    }
  });
});

describe('smoke-dist entry budget verification', () => {
  test('passes valid dist and enforces entry JS/CSS/preload budgets, leak checks, and font preloads', () => {
    const valid = makeTempDist({
      fontPreloadHref: '/assets/geist-latin-wght-normal-abc123.woff2',
    });
    const oversizedJs = makeTempDist({ entryJsSize: 500 * 1024 });
    const oversizedCss = makeTempDist({ entryCssSize: 200 * 1024 });
    const leakedDep = makeTempDist({
      extraPreloadJs: { name: 'embedpdf-engine-abc.js', size: 1024 },
    });
    const missingFont = makeTempDist({
      fontPreloadHref: '/assets/geist-latin-wght-normal-missing.woff2',
      createFontAsset: false,
    });

    try {
      const summary = verifyDistBundle(valid, 'windows');
      expect(summary.entryJsBytes).toBe(1024);
      expect(summary.entryCssBytes).toBe(512);
      expect(summary.fontPreloadCount).toBe(1);

      expect(() => verifyDistBundle(oversizedJs, 'windows')).toThrow(
        /Entry JS bundle/,
      );
      expect(() => verifyDistBundle(oversizedCss, 'windows')).toThrow(
        /Entry CSS bundle/,
      );
      expect(() => verifyDistBundle(leakedDep, 'windows')).toThrow(
        /Heavy lazy dependency leaked/,
      );
      expect(() => verifyDistBundle(missingFont, 'windows')).toThrow(
        /font preload asset does not exist/,
      );
    } finally {
      for (const dir of [valid, oversizedJs, oversizedCss, leakedDep, missingFont]) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});
