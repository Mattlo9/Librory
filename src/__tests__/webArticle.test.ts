import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { getDisplayDomain, normalizeArticleUrl } from '@/lib/validation';
import {
  buildArticleFromManualInput,
  extractReadableArticleFromHtml,
} from '@/services/articleExtractor';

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
];

async function createFullTestDb(): Promise<Database> {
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

describe('Web article URL normalization helpers', () => {
  test('strips tracking params, fragments, and trailing slashes while preserving meaningful params', () => {
    expect(
      normalizeArticleUrl(
        'https://www.example.org/blog/offline-reading/?utm_source=hn&utm_medium=social&id=42&fbclid=xyz#comments',
      ),
    ).toBe('https://www.example.org/blog/offline-reading?id=42');

    expect(
      normalizeArticleUrl('https://example.org/post/?gclid=123&mc_cid=abc'),
    ).toBe('https://example.org/post');

    expect(normalizeArticleUrl('https://example.org/')).toBe(
      'https://example.org/',
    );

    expect(normalizeArticleUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeArticleUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeArticleUrl('http://localhost:3000/post')).toBeNull();
    expect(normalizeArticleUrl('http://127.0.0.1/admin')).toBeNull();

    expect(getDisplayDomain('https://www.example.org/blog/a')).toBe(
      'example.org',
    );
    expect(getDisplayDomain('javascript:alert(1)')).toBe('');
  });
});

describe('Article Readability extractor & well-formed XHTML serializer', () => {
  test('extracts metadata, promotes lazy images, strips unsafe nodes, builds TOC, and emits valid XHTML', () => {
    const win = new Window();
    try {
      const parser = new win.DOMParser() as unknown as DOMParser;
      const doc = win.document as unknown as Document;

      const html = `<!DOCTYPE html>
      <html lang="es">
        <head>
          <title>Guía de Lectura Offline | Blog</title>
          <meta property="og:title" content="Guía de Lectura Offline" />
          <meta name="author" content="Ada Lovelace" />
          <meta property="og:site_name" content="Cuaderno Digital" />
          <meta property="article:published_time" content="2026-12-15T10:30:00Z" />
          <meta property="og:description" content="Cómo conservar ensayos y documentación web de forma local y privada durante años." />
          <meta property="og:image" content="/assets/hero.jpg" />
        </head>
        <body>
          <nav><a href="/home">Inicio</a></nav>
          <article>
            <h1>Guía de Lectura Offline</h1>
            <p>En la web moderna los enlaces se rompen con demasiada frecuencia. Guardar los textos importantes en formato EPUB local permite leerlos sin distracciones, subrayarlos y buscar en ellos sin conexión.</p>
            <script>window.evil = true;</script>
            <style>.hidden { display: none; }</style>
            <iframe src="https://ads.example/banner"></iframe>
            <h2>Por qué usar EPUB local</h2>
            <p>Un archivo EPUB es un contenedor abierto y portátil. A diferencia de los marcadores de navegador, el contenido sigue disponible aunque el servidor desaparezca.</p>
            <figure>
              <img data-src="/images/diagram.png" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" alt="Diagrama local" onclick="alert(1)" />
              <figcaption>Arquitectura local-first.</figcaption>
            </figure>
            <img src="https://tracker.example/pixel.gif" width="1" height="1" alt="" />
            <img src="/images/logo.svg" alt="SVG ignorado" />
            <h3>Ventajas prácticas</h3>
            <p>Puedes combinar lectura tipográfica con subrayados anclados, marcadores y búsqueda FTS5. También puedes abrir enlaces externos como <a href="/referencia" style="color:red">esta referencia</a> o ignorar <a href="javascript:alert(1)">enlaces inseguros</a>.</p>
            <br>
            <hr>
            <p>Finalizamos con un resumen práctico y limpio para tu biblioteca personal de estudio.</p>
          </article>
        </body>
      </html>`;

      const article = extractReadableArticleFromHtml(
        html,
        'https://example.org/posts/offline/?utm_source=test',
        parser,
        doc,
      );

      expect(article.title).toBe('Guía de Lectura Offline');
      expect(article.author).toBe('Ada Lovelace');
      expect(article.siteName).toBe('Cuaderno Digital');
      expect(article.sourceUrl).toBe('https://example.org/posts/offline');
      expect(article.publishedAt).toBe('2026-12-15');
      expect(article.language).toBe('es');
      expect(article.leadImageUrl).toBe('https://example.org/assets/hero.jpg');
      expect(article.imageUrls).toEqual(['https://example.org/images/diagram.png']);
      expect(article.tocEntries).toEqual([
        { id: 'sec-1', label: 'Por qué usar EPUB local', depth: 1 },
        { id: 'sec-2', label: 'Ventajas prácticas', depth: 2 },
      ]);
      expect(article.wordCount >= 50).toBe(true);
      expect(article.readingMinutes >= 1).toBe(true);

      // Must strip dangerous elements, trackers, SVGs, inline styles, and event handlers.
      expect(article.bodyXhtml).not.toContain('<script');
      expect(article.bodyXhtml).not.toContain('<style');
      expect(article.bodyXhtml).not.toContain('<iframe');
      expect(article.bodyXhtml).not.toContain('onclick');
      expect(article.bodyXhtml).not.toContain('style=');
      expect(article.bodyXhtml).not.toContain('javascript:');
      expect(article.bodyXhtml).not.toContain('tracker.example');
      expect(article.bodyXhtml).not.toContain('logo.svg');
      expect(article.bodyXhtml).toContain('__LIBRORY_IMG_0__');
      expect(article.bodyXhtml).toContain('https://example.org/referencia');
      expect(article.bodyXhtml).toContain('id="sec-1"');
      expect(article.bodyXhtml).toContain('id="sec-2"');

      // Output MUST parse cleanly as strict XHTML (zero parsererror).
      const wrapped = `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><body>${article.bodyXhtml}</body></html>`;
      const xhtmlDoc = parser.parseFromString(wrapped, 'application/xhtml+xml');
      expect(xhtmlDoc.getElementsByTagName('parsererror').length).toBe(0);
    } finally {
      win.close();
    }
  });

  test('builds well-formed article XHTML from manual plain text and pasted HTML', () => {
    const win = new Window();
    try {
      const parser = new win.DOMParser() as unknown as DOMParser;
      const doc = win.document as unknown as Document;

      const plain = buildArticleFromManualInput(
        {
          title: 'Ensayo Manual & Notas',
          author: 'Autora',
          sourceUrl: 'https://example.org/manual/?utm_campaign=x',
          rawContent:
            'Primer párrafo con <caracteres> especiales.\nSegunda línea.\n\n## Sección Uno\n\nTexto de la sección uno.',
        },
        parser,
        doc,
      );

      expect(plain.title).toBe('Ensayo Manual & Notas');
      expect(plain.author).toBe('Autora');
      expect(plain.sourceUrl).toBe('https://example.org/manual');
      expect(plain.tocEntries).toEqual([
        { id: 'sec-1', label: 'Sección Uno', depth: 1 },
      ]);
      expect(plain.bodyXhtml).toContain('&lt;caracteres&gt;');
      expect(plain.bodyXhtml).toContain('<br/>');

      const wrappedPlain = `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><body>${plain.bodyXhtml}</body></html>`;
      expect(
        parser
          .parseFromString(wrappedPlain, 'application/xhtml+xml')
          .getElementsByTagName('parsererror').length,
      ).toBe(0);

      const pastedHtml = buildArticleFromManualInput(
        {
          title: 'Fragmento HTML',
          rawContent:
            '<p>Párrafo copiado desde navegador con <strong>énfasis</strong>.</p><script>alert(1)</script>',
        },
        parser,
        doc,
      );
      expect(pastedHtml.title).toBe('Fragmento HTML');
      expect(pastedHtml.bodyXhtml).toContain('<strong>énfasis</strong>');
      expect(pastedHtml.bodyXhtml).not.toContain('<script');
    } finally {
      win.close();
    }
  });
});

describe('SQLite migration 014 source_url constraints & index', () => {
  test('accepts valid http(s) URLs and NULL while rejecting unsafe schemes, NUL, and oversize values', async () => {
    const db = await createFullTestDb();

    db.query(
      `INSERT INTO items (id, title, type, status, file_path, file_format, source_url)
       VALUES ('a1', 'Artículo Web', 'article', 'inbox', 'books/a1.epub', 'epub', 'https://example.org/post')`,
    ).run();

    db.query(
      `INSERT INTO items (id, title, type, status, file_path, file_format, source_url)
       VALUES ('b1', 'Libro Local', 'book', 'to_read', 'books/b1.pdf', 'pdf', NULL)`,
    ).run();

    const found = db
      .query(`SELECT id FROM items WHERE source_url = 'https://example.org/post'`)
      .get() as { id: string } | null;
    expect(found?.id).toBe('a1');

    expect(() =>
      db
        .query(
          `INSERT INTO items (id, title, type, status, file_path, file_format, source_url)
           VALUES ('bad1', 'Bad', 'article', 'inbox', 'books/bad1.epub', 'epub', 'javascript:alert(1)')`,
        )
        .run(),
    ).toThrow();

    expect(() =>
      db
        .query(
          `UPDATE items SET source_url = 'file:///C:/Windows/win.ini' WHERE id = 'a1'`,
        )
        .run(),
    ).toThrow();

    expect(() =>
      db
        .query(`UPDATE items SET source_url = ? WHERE id = 'a1'`)
        .run(`https://example.org/${'x'.repeat(2040)}`),
    ).toThrow();

    expect(() =>
      db
        .query(`UPDATE items SET source_url = ? WHERE id = 'a1'`)
        .run('https://example.org/a\0b'),
    ).toThrow();

    const idx = db
      .query(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_items_source_url'`,
      )
      .get() as { name: string } | null;
    expect(idx?.name).toBe('idx_items_source_url');
  });
});
