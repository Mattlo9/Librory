import { describe, expect, test } from 'bun:test';
import { zipSync } from 'fflate';
import { Window } from 'happy-dom';
import { buildObsidianMarkdown } from '@/features/notes/lib/obsidianExport';
import { formatClock, formatDurationCompact, formatPeakHour } from '@/features/pomodoro/lib/formatTime';
import { safeUnzipEpub } from '@/lib/safeZip';
import { buildShelfTree } from '@/lib/shelfTree';
import { sanitizeFtsQuery } from '@/lib/text';
import {
  escapeYamlString,
  isSafeAssetUrl,
  isSafeHttpUrl,
  isSafeItemFilePath,
  isSafeItemId,
  isSafeStoredBookPath,
  isSafeStoredCoverPath,
  isWindowsReservedName,
  sanitizeNoteFilename,
  sanitizeNoteFolder,
} from '@/lib/validation';
import { sanitizeChapterMarkupToHtml } from '@/services/epubReaderService';
import type { NoteWithItem, ShelfWithCount } from '@/types/domain';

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

describe('EPUB/ZIP Bomb & Prototype Safety (SEC-07, SEC-25)', () => {
  test('extracts valid archive into prototype-safe Map', () => {
    const zipped = zipSync({
      'META-INF/container.xml': new TextEncoder().encode('<container/>'),
      '__proto__': new TextEncoder().encode('ignored'),
    });
    const map = safeUnzipEpub(zipped);
    expect(map.get('meta-inf/container.xml')).toBeInstanceOf(Uint8Array);
    expect(map.has('__proto__')).toBe(false);
    expect(map.get('toString')).toBeUndefined();
  });

  test('rejects spoofed non-ZIP buffers', () => {
    expect(() => safeUnzipEpub(new TextEncoder().encode('%PDF-1.7 fake'))).toThrow();
  });

  test('rejects high compression-ratio Zip Bombs before full decompression', () => {
    // 512 KiB of zeroes compresses to < 1 KiB (>500x compression ratio)
    const bombPayload = new Uint8Array(512 * 1024);
    const bombZip = zipSync({ 'bomb.xhtml': bombPayload }, { level: 9 });
    expect(() => safeUnzipEpub(bombZip)).toThrow(/compresión|bomba ZIP/i);
  });

  test('rejects archives exceeding entry count limits', () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 20; i += 1) {
      entries[`f${i}.txt`] = new Uint8Array([65]);
    }
    const archive = zipSync(entries);
    expect(() => safeUnzipEpub(archive, { maxEntries: 10 })).toThrow(/límite/i);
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
      tags_json: '["a\\r---"]',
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
    const inlineRegex =
      /(\[\[[^[\]\n]+\]\]|`[^`\n]+`|\*\*[^*\n]+?\*\*|~~[^~\n]+?~~|\*[^*\n]+?\*|\[[^[\]\n]+\]\([^\s)]+\)|#[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9/_-]{0,40})/g;
    const wikilinkRegex = /\[\[([^[\]\n]+)\]\]/g;
    const adversarial = '['.repeat(50_000);

    const start = performance.now();
    const m1 = Array.from(adversarial.matchAll(inlineRegex));
    const m2 = Array.from(adversarial.matchAll(wikilinkRegex));
    const elapsed = performance.now() - start;

    expect(m1.length).toBe(0);
    expect(m2.length).toBe(0);
    expect(elapsed).toBeLessThan(200);
  });
});

describe('FTS5 Sanitization, Cycle-Safe Shelf Tree & Numeric Bounds (SEC-21, SEC-27, SEC-28)', () => {
  test('bounds FTS5 query length, strips NUL/control bytes, and caps token expansion', () => {
    const huge = 'word '.repeat(500);
    const q = sanitizeFtsQuery(huge);
    expect(q.split(' ').length).toBe(12);
    expect(sanitizeFtsQuery('hello\0world "test":*(x)')).toBe('"helloworld"* "testx"*');
  });

  test('preserves all shelves even when corrupted cycles exist', () => {
    const makeShelf = (id: string, parent_id: string | null): ShelfWithCount => ({
      id,
      name: id,
      parent_id,
      category: 'custom',
      sort_order: 0,
      created_at: '',
      updated_at: '',
      direct_item_count: 0,
      item_count: 0,
    });

    const tree = buildShelfTree([
      makeShelf('self', 'self'),
      makeShelf('a', 'b'),
      makeShelf('b', 'a'),
      makeShelf('c', 'a'),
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
