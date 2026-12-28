import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { INLINE_TOKEN_REGEX } from '@/components/ui/markdown-preview';
import { buildAnkiTsv } from '@/features/flashcards/lib/ankiExport';
import { buildObsidianMarkdown } from '@/features/notes/lib/obsidianExport';
import {
  formatClock,
  formatDurationCompact,
  formatPeakHour,
} from '@/features/pomodoro/lib/formatTime';
import { inspectRasterHeader } from '@/lib/imageEncoding';
import { buildShelfTree } from '@/lib/shelfTree';
import { sanitizeFtsQuery } from '@/lib/text';
import {
  escapeYamlString,
  isSafeAssetUrl,
  isSafeBookProtocolUrl,
  isSafeHexColor,
  isSafeHttpUrl,
  isSafeItemFilePath,
  isSafeItemId,
  isSafeStoredBookPath,
  isSafeStoredCoverPath,
  isWindowsReservedName,
  sanitizeNoteFilename,
  sanitizeNoteFolder,
} from '@/lib/validation';
import { parseChapterDocument, sanitizeChapterMarkupToHtml } from '@/services/epubSanitizer';
import { buildEpubAssetUrl } from '@/services/fileService';
import type { FlashcardWithItem, NoteWithItem, ShelfWithCount } from '@/types/domain';
import {
  buildLatestJsonManifest,
  verifyMinisignSignature,
} from '../../.github/scripts/build-latest-json.mjs';
import { verifyDistBundle } from '../../scripts/smoke-dist.mjs';
import {
  findRawIpcBypasses,
  stripComments,
  verifyCapabilitiesConfig,
  verifyTauriSecurityConfig,
} from '../../scripts/verify-ipc-contract.mjs';

describe('Path, ID & URL Validation (SEC-02, SEC-08, SEC-09, SEC-19, SEC-24)', () => {
  test('validates safe book, cover, and item paths strictly', () => {
    expect(isSafeItemId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(isSafeItemId('CON')).toBe(false);
    expect(isSafeItemId('../escape')).toBe(false);

    expect(isSafeStoredBookPath('books/item_123.pdf')).toBe(true);
    expect(isSafeStoredBookPath('books/item_123.epub')).toBe(true);
    expect(isSafeStoredBookPath('books/../library.db')).toBe(false);
    expect(isSafeStoredBookPath('books/payload.bat')).toBe(false);
    expect(isSafeStoredBookPath('books/payload.exe')).toBe(false);
    expect(isSafeStoredBookPath('books/NUL.pdf')).toBe(false);
    expect(isSafeStoredBookPath('books/nested/file.pdf')).toBe(false);
    expect(isSafeStoredBookPath('sample/demo.pdf')).toBe(false);

    expect(isSafeStoredCoverPath('covers/item_123.webp')).toBe(true);
    expect(isSafeStoredCoverPath('covers/../library.db')).toBe(false);
    expect(isSafeStoredCoverPath('covers/icon.svg')).toBe(false);
    expect(isSafeStoredCoverPath('covers/AUX.webp')).toBe(false);

    expect(isSafeItemFilePath('sample/local-first.pdf')).toBe(true);
    expect(isSafeItemFilePath('books/abc.epub')).toBe(true);
    expect(isSafeItemFilePath('sample/../books/abc.pdf')).toBe(false);

    expect(isSafeAssetUrl('asset://localhost/covers/a.webp')).toBe(true);
    expect(isSafeAssetUrl('http://asset.localhost/covers/a.webp')).toBe(true);
    expect(isSafeAssetUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeAssetUrl('https://evil.example/cover.png')).toBe(false);

    expect(isSafeBookProtocolUrl('librory-book://localhost/books/a.pdf')).toBe(true);
    expect(isSafeBookProtocolUrl('http://librory-book.localhost/books/a.pdf')).toBe(true);
    expect(isSafeBookProtocolUrl('https://librory-book.localhost/epub/a/asset/img.png')).toBe(true);
    expect(isSafeBookProtocolUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeBookProtocolUrl('https://evil.example/books/a.pdf')).toBe(false);
  });

  test('blocks unsafe URL schemes and internal/loopback hosts', () => {
    expect(isSafeHttpUrl('https://example.org/book?p=1')).toBe(true);
    expect(isSafeHttpUrl('http://example.org')).toBe(true);

    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<h1>x</h1>')).toBe(false);
    expect(isSafeHttpUrl('file:///C:/Windows/win.ini')).toBe(false);
    expect(isSafeHttpUrl('smb://attacker.example/share')).toBe(false);
    expect(isSafeHttpUrl('http://ipc.localhost/invoke')).toBe(false);
    expect(isSafeHttpUrl('http://asset.localhost/covers/a.webp')).toBe(false);
    expect(isSafeHttpUrl('http://127.0.0.1:1420')).toBe(false);
    expect(isSafeHttpUrl('http://localhost:8080')).toBe(false);
    expect(isSafeHttpUrl('http://[::ffff:127.0.0.1]/admin')).toBe(false);
    expect(isSafeHttpUrl('http://[::ffff:7f00:1]/admin')).toBe(false);
    expect(isSafeHttpUrl('http://[::ffff:0.0.0.0]/')).toBe(false);
    expect(isSafeHttpUrl('http://[0:0:0:0:0:ffff:7f00:1]/')).toBe(false);
    expect(isSafeHttpUrl('http://[::127.0.0.1]/')).toBe(false);
    expect(isSafeHttpUrl('https://[2606:4700:4700::1111]/')).toBe(true);
    expect(isSafeHttpUrl('https://example.org/\nHeader: injected')).toBe(false);
  });

  test('detects Windows reserved DOS device names', () => {
    for (const name of ['CON', 'prn', 'Aux.md', 'NUL.pdf', 'COM1', 'lpt9.txt']) {
      expect(isWindowsReservedName(name)).toBe(true);
    }
    expect(isWindowsReservedName('console')).toBe(false);
    expect(isWindowsReservedName('notes')).toBe(false);
  });
});

describe('EPUB Allowlist HTML Sanitizer (SEC-01, SEC-08)', () => {
  test('blocks XML namespace-prefixed dangerous tags, raw-text mXSS, template, style, and DOM clobbering with real DOMParser', () => {
    const win = new Window();
    try {
      const parser = new win.DOMParser();
      const xhtmlPayload = `<?xml version="1.0" encoding="utf-8"?>
        <html xmlns="http://www.w3.org/1999/xhtml" xmlns:x="urn:evil" xmlns:xlink="http://www.w3.org/1999/xlink">
          <body>
            <x:script>alert(1)</x:script>
            <x:meta http-equiv="refresh" content="0;url=https://evil.example"/>
            <x:base href="https://evil.example/"/>
            <x:style>body { display: none; }</x:style>
            <x:iframe src="blob:evil"></x:iframe>
            <xmp>&lt;/xmp&gt;&lt;img src=x onerror=alert(1)&gt;</xmp>
            <noembed>&lt;script&gt;evil()&lt;/script&gt;</noembed>
            <template><script>alert(2)</script></template>
            <p id="root" style="position:fixed;inset:0;z-index:99999" onclick="alert(3)" role="dialog">Safe paragraph text</p>
            <a href="javascript:alert(4)">Bad link</a>
            <a href="https://example.org/ref">External ref</a>
            <svg xmlns="http://www.w3.org/2000/svg">
              <script>alert(5)</script>
              <image xlink:href="images/cover.jpg"/>
              <image xlink:href="images/vector.svg"/>
            </svg>
          </body>
        </html>`;

      const xhtmlDoc = parser.parseFromString(xhtmlPayload, 'application/xhtml+xml');
      const xhtmlSanitized = sanitizeChapterMarkupToHtml(
        xhtmlDoc as unknown as Document,
        'OEBPS/ch1.xhtml',
        (zipPath) => (zipPath.endsWith('.jpg') ? 'blob:safe-cover' : null),
        win.document as unknown as Document,
      );

      const htmlPayload = `<body>
        <script>alert(1)</script>
        <xmp></xmp><img src=x onerror=alert(1)>
        <template><img src=x onerror=alert(2)></template>
        <p id="root" style="position:fixed" onclick="alert(3)">Safe HTML paragraph</p>
        <a href="vbscript:msgbox(1)">Bad vbs</a>
      </body>`;
      const htmlDoc = parser.parseFromString(htmlPayload, 'text/html');
      const htmlSanitized = sanitizeChapterMarkupToHtml(
        htmlDoc as unknown as Document,
        'OEBPS/ch1.html',
        () => null,
        win.document as unknown as Document,
      );

      for (const output of [xhtmlSanitized, htmlSanitized]) {
        expect(output).not.toContain('<script');
        expect(output).not.toContain('<meta');
        expect(output).not.toContain('<base');
        expect(output).not.toContain('<style');
        expect(output).not.toContain('<iframe');
        expect(output).not.toContain('<xmp');
        expect(output).not.toContain('<noembed');
        expect(output).not.toContain('<template');
        expect(output).not.toContain('<svg');
        expect(output).not.toContain('onclick');
        expect(output).not.toContain('onerror');
        expect(output).not.toContain('style=');
        expect(output).not.toContain('role=');
        expect(output).not.toContain('javascript:');
        expect(output).not.toContain('vbscript:');
        expect(output).not.toContain(' id="root"');
      }

      expect(xhtmlSanitized).toContain('data-epub-id="root"');
      expect(xhtmlSanitized).toContain('Safe paragraph text');
      expect(xhtmlSanitized).toContain('href="https://example.org/ref"');
      expect(xhtmlSanitized).toContain('title="https://example.org/ref"');
      expect(xhtmlSanitized).toContain('data-epub-external="true"');
      expect(xhtmlSanitized).toContain('draggable="false"');
      expect(xhtmlSanitized).toContain('<img src="blob:safe-cover">');
      expect(xhtmlSanitized).not.toContain('vector.svg');
      expect(htmlSanitized).toContain('data-epub-id="root"');
      expect(htmlSanitized).toContain('Safe HTML paragraph');
    } finally {
      win.close();
    }
  });
});

describe('Obsidian YAML Breakout, Windows Reserved Names & ReDoS (SEC-18, SEC-20, SEC-24)', () => {
  test('neutralizes CR, Unicode line separators, and unquoted timestamps in YAML frontmatter', () => {
    const escaped = escapeYamlString('Title\r---\rinjected: true\u2028line\u0000end');
    expect(escaped).not.toContain('\r');
    expect(escaped).not.toContain('\n');
    expect(escaped).not.toContain('\u2028');
    expect(escaped).not.toContain('\u0000');

    const note: NoteWithItem = {
      id: 'n1',
      title: 'Book\r---\revil: 1',
      content: 'Body text',
      folder: '../secret/CON/Notas',
      tags: ['tag\r---\rexp'],
      item_id: null,
      is_pinned: 0,
      created_at: '2026-11-24T00:00:00Z\r---\revil: 2',
      updated_at: '2026-11-24T00:00:00Z',
      item_title: 'Evil\u2029---',
      item_author: 'Author\u0085---',
    };

    const md = buildObsidianMarkdown(note);
    const lines = md.split('\n');
    const delimiterLines = lines.filter((l) => l.trim() === '---');
    expect(delimiterLines.length).toBe(2);
    expect(md).toContain('created: "');
    expect(md).toContain('folder: "secret/_CON/Notas"');
  });

  test('sanitizes note filenames & folders linearly without ReDoS', () => {
    expect(sanitizeNoteFilename('CON')).toBe('_CON.md');
    expect(sanitizeNoteFilename('nul.md')).toBe('_nul.md');
    expect(sanitizeNoteFolder('../a/../../AUX/./b..')).toBe('a/_AUX/b');
    expect(sanitizeNoteFolder('Notas: 2026/a<b*c/CON')).toBe('Notas 2026/a b c/_CON');

    const start = performance.now();
    const evilFilename = `a${'.'.repeat(50_000)}b`;
    const result = sanitizeNoteFilename(evilFilename);
    const elapsed = performance.now() - start;
    expect(result.endsWith('.md')).toBe(true);
    expect(elapsed).toBeLessThan(200);
  });

  test('markdown inline & wikilink regexes stay linear on adversarial unclosed brackets', () => {
    const wikilinkRegex = /\[\[([^[\]\n]+)\]\]/g;
    const adversarial = '['.repeat(50_000);
    const adversarialParens = `[text](${'('.repeat(50_000)}`;

    const start = performance.now();
    const m1 = Array.from(adversarial.matchAll(INLINE_TOKEN_REGEX));
    const m2 = Array.from(adversarial.matchAll(wikilinkRegex));
    const m3 = Array.from(adversarialParens.matchAll(INLINE_TOKEN_REGEX));
    const elapsed = performance.now() - start;

    expect(m1.length).toBe(0);
    expect(m2.length).toBe(0);
    expect(m3.length).toBe(0);
    expect(elapsed).toBeLessThan(200);
  });
});

function makeShelfWithCount(id: string, parent_id: string | null): ShelfWithCount {
  return {
    id,
    name: id,
    parent_id,
    category: 'custom',
    sort_order: 0,
    created_at: '',
    updated_at: '',
    direct_item_count: 0,
    item_count: 0,
  };
}

describe('FTS5 Sanitization, Cycle-Safe Shelf Tree & Numeric Bounds (SEC-21, SEC-27, SEC-28)', () => {
  test('bounds FTS5 query length, strips NUL/control bytes, and caps token expansion', () => {
    const huge = 'word '.repeat(500);
    const q = sanitizeFtsQuery(huge);
    expect(q.split(' ').length).toBe(12);
    expect(sanitizeFtsQuery('hello\0world "test":*(x)')).toBe('"helloworld"* "testx"*');
  });

  test('preserves all shelves even when corrupted cycles exist', () => {
    const tree = buildShelfTree([
      makeShelfWithCount('self', 'self'),
      makeShelfWithCount('a', 'b'),
      makeShelfWithCount('b', 'a'),
      makeShelfWithCount('c', 'a'),
    ]);

    const visited = new Set<string>();
    const walk = (nodes: typeof tree) => {
      for (const n of nodes) {
        expect(visited.has(n.id)).toBe(false);
        visited.add(n.id);
        walk(n.children);
      }
    };
    walk(tree);
    expect(visited.size).toBe(4);
  });

  test('guards time formatters against NaN and Infinity', () => {
    expect(formatClock(Number.NaN)).toBe('00:00');
    expect(formatClock(Number.POSITIVE_INFINITY)).toBe('00:00');
    expect(formatClock(-10)).toBe('00:00');
    expect(formatDurationCompact(Number.NaN)).toBe('0 min');
    expect(formatPeakHour(Number.NaN)).toBe('—');
  });
});

describe('Zustand Persist Rehydration Hardening (SEC-21)', () => {
  test('clamps corrupted localStorage payloads and ignores injected keys', async () => {
    const backing = new Map<string, string>();
    backing.set(
      'librory-pomodoro-v1',
      JSON.stringify({
        state: {
          focusMinutes: -50,
          shortBreakMinutes: 999999,
          longBreakMinutes: Number.NaN,
          cyclesBeforeLongBreak: 100000000,
          autoStartNext: 'yes',
          status: 'running',
          phase: 'long_break',
          start: null,
        },
        version: 1,
      }),
    );
    backing.set(
      'librory-ui-v1',
      JSON.stringify({
        state: {
          coverSize: 999999,
          viewMode: 'malicious',
          sortBy: 'DROP TABLE',
          theme: 'evil',
          expandedShelfIds: null,
          activeSection: 'stats',
          setTheme: null,
        },
        version: 1,
      }),
    );

    const mockStorage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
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
    const g = globalThis as unknown as {
      localStorage?: Storage;
      window?: { localStorage: Storage };
    };
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(g, 'localStorage');
    const prevWindowDesc = Object.getOwnPropertyDescriptor(g, 'window');

    try {
      g.localStorage = mockStorage as unknown as Storage;
      g.window = { localStorage: mockStorage as unknown as Storage };

      const { useNavigationStore } = await import('@/store/navigationStore');
      const { usePomodoroSessionStore } = await import('@/store/pomodoroSessionStore');
      const { usePreferencesStore } = await import('@/store/preferencesStore');
      await usePreferencesStore.persist.rehydrate();

      const prefs = usePreferencesStore.getState();
      const pomo = usePomodoroSessionStore.getState();
      const nav = useNavigationStore.getState();

      expect(prefs.focusMinutes).toBe(1);
      expect(prefs.shortBreakMinutes).toBe(60);
      expect(prefs.cyclesBeforeLongBreak).toBe(8);
      expect(pomo.status).toBe('idle');
      expect(typeof pomo.start).toBe('function');

      expect(prefs.coverSize).toBe(240);
      expect(prefs.viewMode).toBe('grid');
      expect(prefs.sortBy).toBe('created_desc');
      expect(prefs.theme).toBe('dark');
      expect(prefs.expandedShelfIds).toEqual({});
      expect(nav.activeSection).toBe('all');
      expect(typeof prefs.setTheme).toBe('function');

      prefs.setCoverSize(Number.NaN);
      expect(usePreferencesStore.getState().coverSize).toBe(240);
    } finally {
      if (prevLocalStorageDesc) {
        Object.defineProperty(g, 'localStorage', prevLocalStorageDesc);
      } else {
        delete g.localStorage;
      }
      if (prevWindowDesc) {
        Object.defineProperty(g, 'window', prevWindowDesc);
      } else {
        delete g.window;
      }
    }
  });
});

describe('Audit Hardening Regression Suite (SEC-05..SEC-30)', () => {
  test('blocks trailing dots, userinfo, 0.0.0.0/8, IPv6 transition ranges, C1/Bidi controls, and non-localhost protocol hosts', () => {
    expect(isSafeHttpUrl('http://localhost./')).toBe(false);
    expect(isSafeHttpUrl('http://ipc.localhost./invoke')).toBe(false);
    expect(isSafeHttpUrl('http://service.local./')).toBe(false);
    expect(isSafeHttpUrl('http://metadata.internal./')).toBe(false);
    expect(isSafeHttpUrl('https://trusted.example@attacker.example/')).toBe(false);
    expect(isSafeHttpUrl('https://user:pass@example.org/')).toBe(false);
    expect(isSafeHttpUrl('http://0.1.2.3/')).toBe(false);
    expect(isSafeHttpUrl('http://[::ffff:0:127.0.0.1]/')).toBe(false);
    expect(isSafeHttpUrl('http://[64:ff9b::127.0.0.1]/')).toBe(false);
    expect(isSafeHttpUrl('http://[64:ff9b:1::1]/')).toBe(false);
    expect(isSafeHttpUrl('http://[2002:7f00:1::]/')).toBe(false);
    expect(isSafeHttpUrl('http://[fc00::1]/')).toBe(false);
    expect(isSafeHttpUrl('http://[fe80::1]/')).toBe(false);
    expect(isSafeHttpUrl('https://example.org/\u202Egpj.exe')).toBe(false);
    expect(isSafeHttpUrl('https://example.org/\u0085next')).toBe(false);

    expect(isSafeAssetUrl('asset://evil.example/covers/a.webp')).toBe(false);
    expect(isSafeBookProtocolUrl('librory-book://evil.example/books/a.pdf')).toBe(false);
    expect(isSafeHexColor('#6366f1')).toBe(true);
    expect(isSafeHexColor('red; background:url(x)')).toBe(false);
  });

  test('rejects pre-decode pixel-flood image headers and invalid payloads before createImageBitmap', () => {
    // Valid 100x200 PNG IHDR
    const validPng = new Uint8Array(24);
    validPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    validPng.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
    const dvValid = new DataView(validPng.buffer);
    dvValid.setUint32(16, 100, false);
    dvValid.setUint32(20, 200, false);
    expect(inspectRasterHeader(validPng)).toEqual({
      mime: 'image/png',
      width: 100,
      height: 200,
    });

    // Oversized 30,000x30,000 PNG IHDR (pixel flood)
    const bombPng = new Uint8Array(validPng);
    const dvBomb = new DataView(bombPng.buffer);
    dvBomb.setUint32(16, 30_000, false);
    dvBomb.setUint32(20, 30_000, false);
    const bombHeader = inspectRasterHeader(bombPng);
    expect(bombHeader).not.toBeNull();
    expect((bombHeader?.width ?? 0) * (bombHeader?.height ?? 0)).toBeGreaterThanOrEqual(25_000_001);

    // SVG / HTML payload rejected
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(inspectRasterHeader(svgBytes)).toBeNull();
  });

  test('enforces inline data-URI budgets, rejects BMP, and blocks encoded traversal in buildEpubAssetUrl', () => {
    const win = new Window();
    try {
      const parser = new win.DOMParser();
      const hugeB64 = 'A'.repeat(2 * 1024 * 1024 + 64);
      const html = `<body>
        <img id="  cover-id  " src="data:image/png;base64,iVBORw0KGgo=" />
        <img src="data:image/bmp;base64,Qk0=" />
        <img src="data:image/png;base64,${hugeB64}" />
      </body>`;
      const doc = parser.parseFromString(html, 'text/html');
      const sanitized = sanitizeChapterMarkupToHtml(
        doc as unknown as Document,
        'OEBPS/ch1.html',
        () => null,
        win.document as unknown as Document,
      );
      expect(sanitized).toContain('data-epub-id="cover-id"');
      expect(sanitized).not.toContain('image/bmp');
      expect(sanitized).not.toContain(hugeB64.slice(0, 64));
    } finally {
      win.close();
    }

    expect(buildEpubAssetUrl('item-1', 'OEBPS/%2e%2e/secret.png')).toBeNull();
    expect(buildEpubAssetUrl('item-1', 'OEBPS/%252e%252e/secret.png')).toBeNull();
    expect(buildEpubAssetUrl('item-1', 'OEBPS/img%5cbad.png')).toBeNull();
    expect(buildEpubAssetUrl('item-1', 'OEBPS/img%00.png')).toBeNull();
    expect(buildEpubAssetUrl('item-1', '%2fetc/passwd')).toBeNull();
    expect(buildEpubAssetUrl('item-1', 'OEBPS/icon.%73vg')).toBeNull();
    expect(buildEpubAssetUrl('item-1', 'OEBPS/bad%ZZ.png')).toBeNull();
  });

  test('sanitizes untrusted card_type in Anki TSV export and guards navigationStore/preferencesStore', async () => {
    const evilCard = {
      id: 'fc-evil',
      item_id: 'item-1',
      highlight_id: null,
      card_type: 'evil\tinjected\n#tag',
      front_markdown: 'Front',
      back_markdown: 'Back',
      source_quote: '',
      page_number: 1,
      ease_factor: 2.5,
      interval_days: 1,
      repetitions: 0,
      lapses: 0,
      state: 'new',
      due_at: '2026-12-27T00:00:00Z',
      last_reviewed_at: null,
      created_at: '2026-12-27T00:00:00Z',
      updated_at: '2026-12-27T00:00:00Z',
      item_title: 'Book',
      item_author: 'Author',
      item_file_format: 'pdf',
      item_cover_path: null,
      item_cover_preset: null,
    } as unknown as FlashcardWithItem;

    const tsv = buildAnkiTsv([evilCard]);
    const dataLines = tsv.trimEnd().split('\n').slice(4);
    expect(dataLines.length).toBe(1);
    expect(dataLines[0]).toContain('librory::qa');
    expect(dataLines[0]).not.toContain('librory::evil');

    const { useNavigationStore } = await import('@/store/navigationStore');
    useNavigationStore.getState().requestOpenExternalUrl('javascript:alert(1)');
    expect(useNavigationStore.getState().pendingExternalUrl).toBeNull();
    useNavigationStore.getState().requestOpenExternalUrl('http://localhost./');
    expect(useNavigationStore.getState().pendingExternalUrl).toBeNull();
    useNavigationStore.getState().requestOpenExternalUrl('https://example.org/docs');
    expect(useNavigationStore.getState().pendingExternalUrl).toBe('https://example.org/docs');
    useNavigationStore.getState().clearPendingExternalUrl();
    expect(useNavigationStore.getState().pendingExternalUrl).toBeNull();

    const { usePreferencesStore } = await import('@/store/preferencesStore');
    usePreferencesStore.getState().removeExpandedShelfId('toString');
    expect(typeof usePreferencesStore.getState().expandedShelfIds.toString).toBe('function');
  });

  test('verifies Ed25519 minisign signatures, URL origin, and duplicates in build-latest-json.mjs', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
    const rawPubKey = spkiDer.subarray(spkiDer.length - 32);
    const keyId = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const pubPayload = Buffer.concat([Buffer.from('Ed', 'ascii'), keyId, rawPubKey]);
    const pubkeyBase64 = Buffer.from(
      `untrusted comment: minisign public key: test\n${pubPayload.toString('base64')}\n`,
      'utf8',
    ).toString('base64');

    const makeSig = (version: string, sigAlg = 'ED', overrideKeyId = keyId) => {
      const sigBytes64 = sign(null, Buffer.from(`payload-${version}`), privateKey);
      const sigPacket = Buffer.concat([Buffer.from(sigAlg, 'ascii'), overrideKeyId, sigBytes64]);
      const trustedComment = `timestamp:1798348954\tfile:Librory.msi\tversion:${version}`;
      const globalSig = sign(
        null,
        Buffer.concat([sigBytes64, Buffer.from(trustedComment, 'utf8')]),
        privateKey,
      );
      return Buffer.from(
        [
          'untrusted comment: signature from tauri secret key',
          sigPacket.toString('base64'),
          `trusted comment: ${trustedComment}`,
          globalSig.toString('base64'),
        ].join('\n'),
        'utf8',
      ).toString('base64');
    };

    const validSig = makeSig('0.13.1');
    const verified = verifyMinisignSignature({
      signatureText: validSig,
      expectedPubkeyBase64: pubkeyBase64,
      expectedVersion: '0.13.1',
    });
    expect(verified.valid).toBe(true);
    expect(verified.trustedComment).toContain('version:0.13.1');

    // Wrong version rejected
    expect(() =>
      verifyMinisignSignature({
        signatureText: makeSig('0.13.0'),
        expectedPubkeyBase64: pubkeyBase64,
        expectedVersion: '0.13.1',
      }),
    ).toThrow(/version/i);

    // Wrong keyId rejected
    expect(() =>
      verifyMinisignSignature({
        signatureText: makeSig('0.13.1', 'ED', Buffer.from([9, 9, 9, 9, 9, 9, 9, 9])),
        expectedPubkeyBase64: pubkeyBase64,
        expectedVersion: '0.13.1',
      }),
    ).toThrow(/keyId/i);

    // Disallowed URL origin rejected
    expect(() =>
      buildLatestJsonManifest({
        version: '0.13.1',
        tag: 'v0.13.1',
        repo: 'Mattlo9/Librory',
        expectedPubkey: pubkeyBase64,
        assets: [
          {
            name: 'Librory_0.13.1_x64_en-US.msi',
            browser_download_url: 'https://evil.example/Librory_0.13.1_x64_en-US.msi',
          },
          {
            name: 'Librory_0.13.1_x64_en-US.msi.sig',
            browser_download_url: 'https://evil.example/Librory_0.13.1_x64_en-US.msi.sig',
          },
        ],
        signaturesByName: { 'Librory_0.13.1_x64_en-US.msi.sig': validSig },
      }),
    ).toThrow(/Disallowed download URL|github\.com|Invalid download URL/i);
  });

  test('verifies IPC contract policy checks and smoke-dist QuickJS/inline-script enforcement', () => {
    expect(stripComments('const url = "https://example.org/a"; // trailing\n')).toContain(
      'https://example.org/a',
    );
    expect(stripComments('const re = /\\/*/; const x = __TAURI_INTERNALS__;')).toContain(
      '__TAURI_INTERNALS__',
    );
    expect(findRawIpcBypasses()).toEqual([]);
    expect(verifyCapabilitiesConfig()).toEqual([]);
    expect(verifyTauriSecurityConfig()).toEqual([]);

    const tmpIpc = mkdtempSync(join(tmpdir(), 'librory-ipc-multi-'));
    try {
      mkdirSync(join(tmpIpc, 'src'), { recursive: true });
      writeFileSync(
        join(tmpIpc, 'src', 'bad1.ts'),
        "import type { Foo } from './foo';\nimport { invoke } from '@tauri-apps/api/core';\nexport const a = invoke;\n",
      );
      writeFileSync(
        join(tmpIpc, 'src', 'bad2.ts'),
        "import { foo } from './foo';\nimport { invoke } from '@tauri-apps/api/core';\nexport const b = [foo, invoke];\n",
      );
      writeFileSync(
        join(tmpIpc, 'src', 'ok.ts'),
        "import * as foo from './foo';\nimport { convertFileSrc } from '@tauri-apps/api/core';\nexport const c = [foo, convertFileSrc];\n",
      );
      const bypasses = findRawIpcBypasses(tmpIpc);
      expect(bypasses.some((v) => v.includes('bad1.ts'))).toBe(true);
      expect(bypasses.some((v) => v.includes('bad2.ts'))).toBe(true);
      expect(bypasses.some((v) => v.includes('ok.ts'))).toBe(false);
    } finally {
      rmSync(tmpIpc, { recursive: true, force: true });
    }

    // Standalone SVG spine document must sanitize scripts while preserving raster <image> as <img>.
    const svgWin = new Window();
    try {
      const svgMarkup =
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><script>alert(1)</script><image xlink:href="cover.png"/></svg>';
      const svgDoc = parseChapterDocument(
        svgMarkup,
        new svgWin.DOMParser() as unknown as DOMParser,
      );
      const sanitizedSvg = sanitizeChapterMarkupToHtml(
        svgDoc,
        'OEBPS/cover.svg',
        (zipPath) => `librory-book://localhost/epub/item/asset/${zipPath}`,
        svgWin.document as unknown as Document,
      );
      expect(sanitizedSvg).not.toContain('<script');
      expect(sanitizedSvg).not.toContain('alert(1)');
      expect(sanitizedSvg).toContain(
        '<img src="librory-book://localhost/epub/item/asset/OEBPS/cover.png"',
      );
    } finally {
      svgWin.close();
    }

    const tmp = mkdtempSync(join(tmpdir(), 'librory-smoke-sec-'));
    try {
      mkdirSync(join(tmp, 'assets'), { recursive: true });
      writeFileSync(join(tmp, 'assets', 'index-abc.js'), 'console.log("ok");');
      writeFileSync(join(tmp, 'assets', 'lazy-chunk.js'), 'export const x = "__acrojsBoot";');
      writeFileSync(join(tmp, 'assets', 'index-abc.css'), 'body{}');
      writeFileSync(join(tmp, 'assets', 'embedpdf-worker-abc.js'), 'self.onmessage=()=>{};');
      writeFileSync(join(tmp, 'assets', 'pdfium-abc.wasm'), 'wasm');
      writeFileSync(join(tmp, 'assets', 'geist-latin-wght-normal-123.woff2'), 'font');
      writeFileSync(
        join(tmp, 'index.html'),
        '<!doctype html><html><head><link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/geist-latin-wght-normal-123.woff2"><link rel="stylesheet" href="/assets/index-abc.css"></head><body><script type="module" src="/assets/index-abc.js"></script></body></html>',
      );
      expect(() => verifyDistBundle(tmp, 'windows')).toThrow(/__acrojsBoot/i);

      // Remove lazy leak, inject inline script body -> must fail
      writeFileSync(join(tmp, 'assets', 'lazy-chunk.js'), 'export const x = 1;');
      writeFileSync(
        join(tmp, 'index.html'),
        '<!doctype html><html><head><link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/geist-latin-wght-normal-123.woff2"><link rel="stylesheet" href="/assets/index-abc.css"></head><body><script>alert(1)</script><script type="module" src="/assets/index-abc.js"></script></body></html>',
      );
      expect(() => verifyDistBundle(tmp, 'windows')).toThrow(/inline/i);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
