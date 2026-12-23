import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  extractSearchTokens,
  parseHighlightedSnippet,
  SNIPPET_MARK_END,
  SNIPPET_MARK_START,
} from '@/features/search/lib/snippet';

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
];

async function createMigratedTestDb(): Promise<Database> {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA recursive_triggers = ON;
    PRAGMA trusted_schema = OFF;
  `);
  for (const path of MIGRATION_PATHS) {
    const sql = await Bun.file(path).text();
    db.exec(sql);
  }
  return db;
}

describe('Snippet parser and search token helpers', () => {
  test('parses delimited highlights cleanly without HTML or dangling sentinels', () => {
    const raw = `…el bucle ${SNIPPET_MARK_START}equilibrador${SNIPPET_MARK_END} mantiene ${SNIPPET_MARK_START}estabilidad`;
    expect(parseHighlightedSnippet(raw)).toEqual([
      { text: '…el bucle ', highlighted: false },
      { text: 'equilibrador', highlighted: true },
      { text: ' mantiene ', highlighted: false },
      { text: 'estabilidad', highlighted: true },
    ]);

    expect(extractSearchTokens('  "Epistemología" (local): BM25!  ')).toEqual([
      'epistemologia',
      'local',
      'bm25!',
    ]);
  });
});

describe('SQLite migrations 008–010 compressed book_content_fts integration', () => {
  test('enforces compressed triggers, accent-insensitive contentless_delete FTS5, and cascade cleanup', async () => {
    const db = await createMigratedTestDb();

    // Empty DB summary query must return zeros rather than NULL errors
    const emptySummary = db
      .query(
        `SELECT
           COUNT(*) AS total_local_books,
           COALESCE(SUM(CASE WHEN bis.status = 'indexed' THEN 1 ELSE 0 END), 0) AS indexed_books,
           COALESCE(SUM(CASE WHEN bis.status = 'empty' THEN 1 ELSE 0 END), 0) AS empty_books,
           COALESCE(SUM(CASE WHEN bis.status = 'error' THEN 1 ELSE 0 END), 0) AS error_books,
           COALESCE(SUM(CASE WHEN bis.status IS NULL OR bis.status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_books
         FROM items i
         LEFT JOIN book_index_status bis ON bis.item_id = i.id
         WHERE i.file_path GLOB 'books/*'`,
      )
      .get() as Record<string, number>;
    expect(emptySummary).toEqual({
      total_local_books: 0,
      indexed_books: 0,
      empty_books: 0,
      error_books: 0,
      pending_books: 0,
    });

    db.query(
      `INSERT INTO items (id, title, author, type, status, file_path, file_format)
       VALUES ('book-1', 'Thinking in Systems', 'Donella Meadows', 'book', 'reading', 'books/book-1.epub', 'epub')`,
    ).run();

    // Pending count picks up book-1 before book_index_status row is created
    const beforeIndexSummary = db
      .query(
        `SELECT COALESCE(SUM(CASE WHEN bis.status IS NULL OR bis.status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_books
         FROM items i
         LEFT JOIN book_index_status bis ON bis.item_id = i.id
         WHERE i.file_path GLOB 'books/*'`,
      )
      .get() as { pending_books: number };
    expect(beforeIndexSummary.pending_books).toBe(1);

    // Validation triggers reject page_number <= 0 and reject empty content + missing content_zstd
    expect(() =>
      db
        .query(
          `INSERT INTO book_content_sections (item_id, page_number, section_title, content)
           VALUES ('book-1', 0, 'Cap 0', 'Texto válido')`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .query(
          `INSERT INTO book_content_sections (item_id, page_number, section_title, content, content_zstd)
           VALUES ('book-1', 1, 'Cap 1', '    ', NULL)`,
        )
        .run(),
    ).toThrow();

    const fakeZstdBlob = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x04, 0x00]);
    const r1 = db
      .query<{ id: number }>(
        `INSERT INTO book_content_sections (item_id, page_number, section_title, content, content_zstd)
         VALUES ('book-1', 4, 'Bucles de Retroalimentación', '', ?)
         RETURNING id`,
      )
      .get(fakeZstdBlob);
    const r2 = db
      .query<{ id: number }>(
        `INSERT INTO book_content_sections (item_id, page_number, section_title, content, content_zstd)
         VALUES ('book-1', 7, 'Puntos de Apalancamiento', '', ?)
         RETURNING id`,
      )
      .get(fakeZstdBlob);

    if (!r1 || !r2) {
      throw new Error('Expected inserted section IDs');
    }

    db.query(
      `INSERT INTO book_content_fts(rowid, section_title, content)
       VALUES (?, 'Bucles de Retroalimentación', 'Un sistema complejo exhibe resiliencia y epistemología adaptativa.')`,
    ).run(r1.id);
    db.query(
      `INSERT INTO book_content_fts(rowid, section_title, content)
       VALUES (?, 'Puntos de Apalancamiento', 'Cambiar el paradigma produce transformaciones profundas.')`,
    ).run(r2.id);

    db.query(
      `INSERT INTO book_index_status (item_id, status, section_count, word_count)
       VALUES ('book-1', 'indexed', 2, 16)`,
    ).run();

    // Accent-insensitive lookup on contentless_delete=1 FTS5 joined back to compressed sections
    const bodyMatch = db
      .query(
        `SELECT s.page_number, length(s.content_zstd) AS blob_len
         FROM book_content_fts
         INNER JOIN book_content_sections s ON s.id = book_content_fts.rowid
         WHERE book_content_fts MATCH '"epistemologia"*'`,
      )
      .get() as { page_number: number; blob_len: number } | null;

    expect(bodyMatch?.page_number).toBe(4);
    expect(bodyMatch?.blob_len).toBe(fakeZstdBlob.length);

    const titleMatch = db
      .query(
        `SELECT s.page_number, s.section_title
         FROM book_content_fts
         INNER JOIN book_content_sections s ON s.id = book_content_fts.rowid
         WHERE book_content_fts MATCH '"apalancamiento"*'`,
      )
      .get() as { page_number: number; section_title: string } | null;

    expect(titleMatch?.page_number).toBe(7);
    expect(titleMatch?.section_title).toBe('Puntos de Apalancamiento');

    // Cascade delete must clear book_content_sections, book_index_status, and contentless_delete FTS5 index
    db.query(`DELETE FROM items WHERE id = 'book-1'`).run();
    const docsize = db
      .query(`SELECT COUNT(*) AS c FROM book_content_fts_docsize`)
      .get() as { c: number };
    const statusCount = db
      .query(`SELECT COUNT(*) AS c FROM book_index_status`)
      .get() as { c: number };
    expect(docsize.c).toBe(0);
    expect(statusCount.c).toBe(0);

    db.exec(
      `INSERT INTO book_content_fts(book_content_fts) VALUES('integrity-check');`,
    );
    db.close();
  });

  test('migration 011 adds cover_preset column and enforces preset format triggers', async () => {
    const db = await createMigratedTestDb();

    db.query(
      `INSERT INTO items (id, title, file_path, file_format, cover_preset)
       VALUES ('p1', 'Preset OK', 'books/p1.pdf', 'pdf', 'editorial:indigo')`,
    ).run();

    const row = db
      .query(`SELECT cover_preset FROM items WHERE id = 'p1'`)
      .get() as { cover_preset: string | null } | null;
    expect(row?.cover_preset).toBe('editorial:indigo');

    db.query(
      `UPDATE items SET cover_preset = 'framed:crimson' WHERE id = 'p1'`,
    ).run();
    expect(() =>
      db
        .query(
          `UPDATE items SET cover_preset = 'invalid:a:b' WHERE id = 'p1'`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .query(`UPDATE items SET cover_preset = 'INVALID' WHERE id = 'p1'`)
        .run(),
    ).toThrow();

    db.query(`UPDATE items SET cover_preset = NULL WHERE id = 'p1'`).run();
    const cleared = db
      .query(`SELECT cover_preset FROM items WHERE id = 'p1'`)
      .get() as { cover_preset: string | null } | null;
    expect(cleared?.cover_preset).toBe(null);

    db.close();
  });
});
