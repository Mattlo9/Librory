import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  formatApaCitation,
  formatBibtexCitation,
  formatCitation,
  formatMlaCitation,
} from '@/lib/citations';
import {
  extractYearFromDateString,
  isoTimestampToLocalDateKey,
  localDateKeyToIsoNoon,
} from '@/lib/date';
import { PREFS_STORAGE_KEY } from '@/lib/storageKeys';
import { usePreferencesStore } from '@/store/preferencesStore';

const MIGRATION_PATHS = [
  'src-tauri/migrations/001_initial_schema.sql',
  'src-tauri/migrations/002_add_favorites.sql',
  'src-tauri/migrations/003_add_study_sessions.sql',
  'src-tauri/migrations/004_add_notes.sql',
  'src-tauri/migrations/005_security_hardening.sql',
  'src-tauri/migrations/006_performance_indexes_and_fts.sql',
  'src-tauri/migrations/007_add_flashcards.sql',
  'src-tauri/migrations/008_add_book_content_fts.sql',
  'src-tauri/migrations/009_phase2_schema_and_indexes.sql',
  'src-tauri/migrations/010_phase3_compressed_book_content.sql',
  'src-tauri/migrations/011_add_cover_preset.sql',
  'src-tauri/migrations/012_add_bookmarks.sql',
  'src-tauri/migrations/013_expand_cover_preset.sql',
  'src-tauri/migrations/014_add_source_url.sql',
  'src-tauri/migrations/015_add_rating_year_started_at.sql',
];

async function createDbThrough(count: number): Promise<Database> {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA recursive_triggers = ON;
    PRAGMA trusted_schema = OFF;
  `);
  for (const path of MIGRATION_PATHS.slice(0, count)) {
    const sql = await Bun.file(path).text();
    db.exec(sql);
  }
  return db;
}

describe('Date helpers for publication year and reading dates', () => {
  test('extracts standalone 4-digit years within 1000..=2100', () => {
    expect(extractYearFromDateString('2026-12-15T10:30:00Z')).toBe(2026);
    expect(extractYearFromDateString('2008')).toBe(2008);
    expect(extractYearFromDateString('Publicado en mayo 2019')).toBe(2019);
    expect(extractYearFromDateString('0999-01-01')).toBeNull();
    expect(extractYearFromDateString('2101')).toBeNull();
    expect(extractYearFromDateString('123456')).toBeNull();
    expect(extractYearFromDateString(null)).toBeNull();
  });

  test('round-trips local YYYY-MM-DD keys through ISO noon safely', () => {
    const iso = localDateKeyToIsoNoon('2026-05-14');
    expect(iso).not.toBeNull();
    expect(isoTimestampToLocalDateKey(iso)).toBe('2026-05-14');
    expect(isoTimestampToLocalDateKey('2026-02-01')).toBe('2026-02-01');
    expect(isoTimestampToLocalDateKey('')).toBe('');
    expect(isoTimestampToLocalDateKey(null)).toBe('');
    expect(localDateKeyToIsoNoon('2026-02-31')).toBeNull();
    expect(localDateKeyToIsoNoon('')).toBeNull();
  });
});

describe('Bibliographic citation generator (APA 7, MLA 9, BibTeX)', () => {
  test('formats a book with single author in APA, MLA, and BibTeX', () => {
    const source = {
      title: 'Thinking in Systems: A Primer',
      author: 'Donella H. Meadows',
      type: 'book' as const,
      publication_year: 2008,
      source_url: null,
    };

    expect(formatApaCitation(source)).toBe(
      'Meadows, D. H. (2008). Thinking in Systems: A Primer.',
    );
    expect(formatMlaCitation(source)).toBe(
      'Meadows, Donella H. Thinking in Systems: A Primer. 2008.',
    );
    expect(formatBibtexCitation(source)).toBe(
      [
        '@book{meadows2008thinking,',
        '  author = {Meadows, Donella H.},',
        '  title = {Thinking in Systems: A Primer},',
        '  year = {2008}',
        '}',
      ].join('\n'),
    );
  });

  test('handles missing year (s.f.), missing author, and safe web article source_url', () => {
    const webArticle = {
      title: 'Arquitectura local-first',
      author: '',
      type: 'article' as const,
      publication_year: null,
      source_url: 'https://example.org/local-first',
    };

    expect(formatApaCitation(webArticle)).toBe(
      'Arquitectura local-first. (s.f.). https://example.org/local-first',
    );
    expect(formatMlaCitation(webArticle)).toBe(
      '"Arquitectura local-first." https://example.org/local-first.',
    );
    expect(formatBibtexCitation(webArticle)).toBe(
      [
        '@article{anonndarquitectura,',
        '  title = {Arquitectura local-first},',
        '  url = {https://example.org/local-first}',
        '}',
      ].join('\n'),
    );

    const unsafeUrlItem = {
      title: 'Mal URL',
      author: 'Autora',
      type: 'article' as const,
      publication_year: 2024,
      source_url: 'javascript:alert(1)',
    };
    expect(formatCitation(unsafeUrlItem, 'apa')).not.toContain('javascript:');
    expect(formatCitation(unsafeUrlItem, 'mla')).not.toContain('javascript:');
    expect(formatCitation(unsafeUrlItem, 'bibtex')).not.toContain('javascript:');
  });

  test('handles multiple authors, Last-First order, et al., and LaTeX escaping in BibTeX', () => {
    const paper = {
      title: 'C & D: 100% {Safe} _Systems_ #1',
      author: 'Kleppmann, Martin & Wiggins, Adam; Hardenberg, Peter van',
      type: 'paper' as const,
      publication_year: 2019,
      source_url: null,
    };

    expect(formatApaCitation(paper)).toBe(
      'Kleppmann, M., Wiggins, A., y Hardenberg, P. V. (2019). C & D: 100% {Safe} _Systems_ #1.',
    );
    expect(formatMlaCitation(paper)).toBe(
      'Kleppmann, Martin, et al. "C & D: 100% {Safe} _Systems_ #1." 2019.',
    );
    expect(formatBibtexCitation(paper)).toBe(
      [
        '@article{kleppmann2019c,',
        '  author = {Kleppmann, Martin and Wiggins, Adam and Hardenberg, Peter van},',
        '  title = {C \\& D: 100\\% \\{Safe\\} \\_Systems\\_ \\#1},',
        '  year = {2019}',
        '}',
      ].join('\n'),
    );

    const etAl = {
      title: 'Local-First Software',
      author: 'Martin Kleppmann et al.',
      type: 'paper' as const,
      publication_year: 2019,
      source_url: null,
    };
    expect(formatApaCitation(etAl)).toBe(
      'Kleppmann, M., et al. (2019). Local-First Software.',
    );
    expect(formatMlaCitation(etAl)).toBe(
      'Kleppmann, Martin, et al. "Local-First Software." 2019.',
    );
    expect(formatBibtexCitation(etAl)).toContain(
      'author = {Kleppmann, Martin and others}',
    );
  });

  test('maps summary/course/unsorted types to @misc in BibTeX', () => {
    const course = {
      title: 'El curso de diseño',
      author: 'Ana Pérez',
      type: 'course' as const,
      publication_year: 2025,
      source_url: null,
    };
    expect(formatBibtexCitation(course)).toContain('@misc{perez2025curso,');
  });
});

describe('SQLite migration 015 rating, publication_year & started_at', () => {
  test('backfills started_at from last_opened_at for reading/finished items only', async () => {
    const db = await createDbThrough(14);
    db.exec(`
      INSERT INTO items (id, title, type, status, file_path, file_format, last_opened_at)
      VALUES
        ('r1', 'Reading', 'book', 'reading', 'books/r1.pdf', 'pdf', '2026-12-01T10:00:00.000Z'),
        ('f1', 'Finished', 'book', 'finished', 'books/f1.pdf', 'pdf', '2026-11-20T10:00:00.000Z'),
        ('t1', 'To Read', 'book', 'to_read', 'books/t1.pdf', 'pdf', '2026-12-02T10:00:00.000Z'),
        ('i1', 'Inbox', 'book', 'inbox', 'books/i1.pdf', 'pdf', NULL);
    `);

    const mig15 = await Bun.file(MIGRATION_PATHS[14]!).text();
    db.exec(mig15);

    const getStarted = (id: string) =>
      (
        db
          .query('SELECT started_at FROM items WHERE id = ?')
          .get(id) as { started_at: string | null } | null
      )?.started_at ?? null;

    expect(getStarted('r1')).toBe('2026-12-01T10:00:00.000Z');
    expect(getStarted('f1')).toBe('2026-11-20T10:00:00.000Z');
    expect(getStarted('t1')).toBeNull();
    expect(getStarted('i1')).toBeNull();

    const indexes = db
      .query(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_items_rating', 'idx_items_publication_year') ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(indexes.map((i) => i.name)).toEqual([
      'idx_items_publication_year',
      'idx_items_rating',
    ]);
  });

  test('enforces validation triggers on rating, publication_year, and started_at', async () => {
    const db = await createDbThrough(15);

    db.query(
      `INSERT INTO items (id, title, type, status, file_path, file_format, rating, publication_year, started_at)
       VALUES ('ok1', 'OK', 'book', 'reading', 'books/ok1.pdf', 'pdf', 5, 2024, '2026-12-10T12:00:00.000Z')`,
    ).run();

    for (const badRating of [0, 6, -1]) {
      expect(() =>
        db
          .query(`UPDATE items SET rating = ? WHERE id = 'ok1'`)
          .run(badRating),
      ).toThrow();
    }
    expect(() =>
      db
        .query(
          `INSERT INTO items (id, title, type, status, file_path, file_format, rating)
           VALUES ('br1', 'Bad', 'book', 'inbox', 'books/br1.pdf', 'pdf', 4.5)`,
        )
        .run(),
    ).toThrow();

    for (const badYear of [0, 2101, -10]) {
      expect(() =>
        db
          .query(`UPDATE items SET publication_year = ? WHERE id = 'ok1'`)
          .run(badYear),
      ).toThrow();
    }

    expect(() =>
      db
        .query(`UPDATE items SET started_at = '   ' WHERE id = 'ok1'`)
        .run(),
    ).toThrow();
    expect(() =>
      db
        .query(`UPDATE items SET started_at = ? WHERE id = 'ok1'`)
        .run('2026-12-10\0Z'),
    ).toThrow();
    expect(() =>
      db
        .query(`UPDATE items SET started_at = ? WHERE id = 'ok1'`)
        .run('x'.repeat(65)),
    ).toThrow();
  });
});

describe('Preferences store persistence for citationFormat and new sort options', () => {
  const originalLocalStorage = globalThis.localStorage;

  afterEach(() => {
    usePreferencesStore.setState({
      sortBy: 'created_desc',
      citationFormat: 'apa',
    });
    if (originalLocalStorage === undefined) {
      Reflect.deleteProperty(globalThis, 'localStorage');
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalLocalStorage,
        configurable: true,
        writable: true,
      });
    }
  });

  test('accepts rating_desc, year_desc, and citationFormat while rejecting unknown values', async () => {
    const storeMap = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
      removeItem: (k: string) => {
        storeMap.delete(k);
      },
      clear: () => {
        storeMap.clear();
      },
      key: () => null,
      get length() {
        return storeMap.size;
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: fakeStorage,
      configurable: true,
      writable: true,
    });

    storeMap.set(
      PREFS_STORAGE_KEY,
      JSON.stringify({
        state: {
          sortBy: 'rating_desc',
          citationFormat: 'bibtex',
        },
        version: 1,
      }),
    );
    await usePreferencesStore.persist.rehydrate();
    expect(usePreferencesStore.getState().sortBy).toBe('rating_desc');
    expect(usePreferencesStore.getState().citationFormat).toBe('bibtex');

    storeMap.set(
      PREFS_STORAGE_KEY,
      JSON.stringify({
        state: {
          sortBy: 'year_desc',
          citationFormat: 'mla',
        },
        version: 1,
      }),
    );
    await usePreferencesStore.persist.rehydrate();
    expect(usePreferencesStore.getState().sortBy).toBe('year_desc');
    expect(usePreferencesStore.getState().citationFormat).toBe('mla');

    storeMap.set(
      PREFS_STORAGE_KEY,
      JSON.stringify({
        state: {
          sortBy: 'invalid_sort',
          citationFormat: 'chicago',
        },
        version: 1,
      }),
    );
    await usePreferencesStore.persist.rehydrate();
    expect(usePreferencesStore.getState().sortBy).toBe('year_desc');
    expect(usePreferencesStore.getState().citationFormat).toBe('mla');
  });
});
