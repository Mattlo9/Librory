import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  extractSearchTokens,
  parseHighlightedSnippet,
  SNIPPET_MARK_END,
  SNIPPET_MARK_START,
} from '@/features/search/lib/snippet';
import {
  extractEpubTextSections,
  joinPdfTextItems,
  stripMarkupToPlainText,
} from '@/services/bookTextExtractor';

const MIGRATION_PATHS = [
  'src-tauri/migrations/001_initial_schema.sql',
  'src-tauri/migrations/002_add_favorites.sql',
  'src-tauri/migrations/003_add_study_sessions.sql',
  'src-tauri/migrations/004_add_notes.sql',
  'src-tauri/migrations/005_security_hardening.sql',
  'src-tauri/migrations/006_performance_indexes_and_fts.sql',
  'src-tauri/migrations/007_add_flashcards.sql',
  'src-tauri/migrations/008_add_book_content_fts.sql',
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

describe('HTML/XHTML plain text extraction', () => {
  test('strips head/script/style subtrees, preserves block spacing, and decodes entities', () => {
    const html = `<?xml version="1.0" encoding="utf-8"?>
      <html>
        <head>
          <title>Título oculto</title>
          <style>body { color: red; }</style>
        </head>
        <body>
          <script>alert("xss")</script>
          <!-- comentario invisible -->
          <h1>Sistemas &amp; Retroalimentaci&oacute;n</h1>
          <p>Un <em>bucle</em> balanceador corrige desviaciones&#8230; con &laquo;precisión&raquo;.</p>
          <p>Segunda línea\0 con marcadores\uE000 ocultos\uE001.</p>
          <svg><text>texto svg</text></svg>
        </body>
      </html>`;

    const plain = stripMarkupToPlainText(html);
    expect(plain).not.toContain('Título oculto');
    expect(plain).not.toContain('color: red');
    expect(plain).not.toContain('alert');
    expect(plain).not.toContain('comentario invisible');
    expect(plain).not.toContain('texto svg');
    expect(plain).not.toContain('\0');
    expect(plain).not.toContain('\uE000');
    expect(plain).not.toContain('\uE001');
    expect(plain).toContain('Sistemas & Retroalimentación');
    expect(plain).toContain('Un bucle balanceador corrige desviaciones… con «precisión».');
    expect(plain).toContain('Segunda línea con marcadores ocultos.');
  });

  test('processes large adversarial markup in linear O(N) time', () => {
    const chunk = '<div class="wrap"><p data-attr="x>y">Palabra <b>clave</b> <!-- comment --> texto</p></div>';
    const bigHtml = chunk.repeat(2_000); // ~168 KB
    const start = performance.now();
    const text = stripMarkupToPlainText(bigHtml);
    const elapsedMs = performance.now() - start;

    expect(text.length >= 10_000).toBe(true);
    expect(elapsedMs).toBeLessThan(250);
  });
});

describe('PDF text-run joining', () => {
  test('joins tokens, respects EOL, and de-hyphenates lowercase line wraps', () => {
    const joined = joinPdfTextItems([
      { str: 'La', hasEOL: false },
      { str: 'episte-', hasEOL: true },
      { str: 'mología', hasEOL: true },
      { str: 'Local-', hasEOL: true },
      { str: 'First', hasEOL: false },
      { str: 'es', hasEOL: false },
      { str: 'clave.', hasEOL: true },
    ]);

    expect(joined).toBe('La epistemología\nLocal-\nFirst es clave.');
  });
});

describe('Synthetic EPUB chapter text extraction', () => {
  test('resolves OPF spine, NCX/heading titles, and preserves 1-based chapter indices', async () => {
    const containerXml = `<?xml version="1.0"?>
      <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <rootfiles>
          <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
        </rootfiles>
      </container>`;

    const contentOpf = `<?xml version="1.0" encoding="utf-8"?>
      <package version="2.0" xmlns="http://www.idpf.org/2007/opf">
        <manifest>
          <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
          <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
          <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
          <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine toc="ncx">
          <itemref idref="cover"/>
          <itemref idref="ch1"/>
          <itemref idref="ch2"/>
        </spine>
      </package>`;

    const tocNcx = `<?xml version="1.0" encoding="utf-8"?>
      <ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
        <navMap>
          <navPoint id="np1" playOrder="1">
            <navLabel><text>Capítulo I: Ontología Local</text></navLabel>
            <content src="ch1.xhtml"/>
          </navPoint>
        </navMap>
      </ncx>`;

    const coverHtml = `<html><body><div><img src="cover.jpg" alt=""/></div></body></html>`;
    const ch1Html = `<html><body><p>El conocimiento local permanece bajo control del lector.</p></body></html>`;
    const ch2Html = `<html><body><h1>Capítulo II: Índices FTS5</h1><p>Cada consulta clasifica con BM25 y sin depender de la nube.</p></body></html>`;

    const zipBytes = zipSync({
      mimetype: strToU8('application/epub+zip'),
      'META-INF/container.xml': strToU8(containerXml),
      'OEBPS/content.opf': strToU8(contentOpf),
      'OEBPS/toc.ncx': strToU8(tocNcx),
      'OEBPS/cover.xhtml': strToU8(coverHtml),
      'OEBPS/ch1.xhtml': strToU8(ch1Html),
      'OEBPS/ch2.xhtml': strToU8(ch2Html),
    });

    const sections = await extractEpubTextSections(zipBytes);
    expect(sections.length).toBe(2);
    expect(sections[0]).toEqual({
      page_number: 2,
      section_title: 'Capítulo I: Ontología Local',
      content: 'El conocimiento local permanece bajo control del lector.',
    });
    expect(sections[1]).toEqual({
      page_number: 3,
      section_title: 'Capítulo II: Índices FTS5',
      content:
        'Capítulo II: Índices FTS5\n\nCada consulta clasifica con BM25 y sin depender de la nube.',
    });
  });
});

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

describe('SQLite migration 008 book_content_fts integration', () => {
  test('enforces triggers, accent-insensitive FTS5 snippets, summary NULL-safety, and cascade cleanup', async () => {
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

    // Validation triggers reject page_number <= 0 and empty content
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
          `INSERT INTO book_content_sections (item_id, page_number, section_title, content)
           VALUES ('book-1', 1, 'Cap 1', '    ')`,
        )
        .run(),
    ).toThrow();

    db.query(
      `INSERT INTO book_content_sections (item_id, page_number, section_title, content)
       VALUES ('book-1', 4, 'Bucles de Retroalimentación', 'Un sistema complejo exhibe resiliencia y epistemología adaptativa.')`,
    ).run();
    db.query(
      `INSERT INTO book_content_sections (item_id, page_number, section_title, content)
       VALUES ('book-1', 7, 'Puntos de Apalancamiento', 'Cambiar el paradigma produce transformaciones profundas.')`,
    ).run();
    db.query(
      `INSERT INTO book_index_status (item_id, status, section_count, word_count)
       VALUES ('book-1', 'indexed', 2, 16)`,
    ).run();

    // Accent-insensitive lookup + snippet with Private Use markers
    const bodyMatch = db
      .query(
        `SELECT s.page_number,
                snippet(book_content_fts, -1, char(57344), char(57345), '…', 28) AS snippet
         FROM book_content_fts
         INNER JOIN book_content_sections s ON s.id = book_content_fts.rowid
         WHERE book_content_fts MATCH '"epistemologia"*'`,
      )
      .get() as { page_number: number; snippet: string } | null;

    expect(bodyMatch?.page_number).toBe(4);
    expect(bodyMatch?.snippet).toContain('\uE000epistemología\uE001');

    // Match inside section_title column also snippets cleanly with char(57344)/char(57345)
    const titleMatch = db
      .query(
        `SELECT s.page_number,
                snippet(book_content_fts, -1, char(57344), char(57345), '…', 28) AS snippet
         FROM book_content_fts
         INNER JOIN book_content_sections s ON s.id = book_content_fts.rowid
         WHERE book_content_fts MATCH '"apalancamiento"*'`,
      )
      .get() as { page_number: number; snippet: string } | null;

    expect(titleMatch?.page_number).toBe(7);
    expect(titleMatch?.snippet).toContain('\uE000Apalancamiento\uE001');

    // Cascade delete must clear book_content_sections, book_index_status, and FTS5 index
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
});
