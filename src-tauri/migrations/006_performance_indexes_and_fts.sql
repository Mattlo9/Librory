-- 11. Índices de rendimiento en rutas calientes, FTS5 con contenido externo y trigger acotado

-- ============================================================================
-- 1. Migrar tablas FTS5 a contenido externo (content='...', content_rowid='rowid')
--    para eliminar escaneos O(N) en triggers y evitar duplicación 2x de texto
-- ============================================================================

-- 1a. items_fts
DROP TRIGGER IF EXISTS items_fts_ai;
DROP TRIGGER IF EXISTS items_fts_au;
DROP TRIGGER IF EXISTS items_fts_ad;
DROP TABLE IF EXISTS items_fts;

CREATE VIRTUAL TABLE items_fts USING fts5(
    title,
    author,
    notes,
    content='items',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
);

INSERT INTO items_fts(items_fts) VALUES('rebuild');

CREATE TRIGGER items_fts_ai AFTER INSERT ON items BEGIN
    INSERT INTO items_fts(rowid, title, author, notes)
    VALUES (new.rowid, new.title, new.author, new.notes);
END;

CREATE TRIGGER items_fts_au AFTER UPDATE OF title, author, notes ON items
WHEN old.title IS NOT new.title
  OR old.author IS NOT new.author
  OR old.notes IS NOT new.notes
BEGIN
    INSERT INTO items_fts(items_fts, rowid, title, author, notes)
    VALUES ('delete', old.rowid, old.title, old.author, old.notes);
    INSERT INTO items_fts(rowid, title, author, notes)
    VALUES (new.rowid, new.title, new.author, new.notes);
END;

-- Sin borrado duplicado de highlights_fts: ON DELETE CASCADE + recursive_triggers = ON
-- dispara highlights_fts_ad automáticamente en O(1) por rowid.
CREATE TRIGGER items_fts_ad AFTER DELETE ON items BEGIN
    INSERT INTO items_fts(items_fts, rowid, title, author, notes)
    VALUES ('delete', old.rowid, old.title, old.author, old.notes);
END;

-- 1b. highlights_fts
DROP TRIGGER IF EXISTS highlights_fts_ai;
DROP TRIGGER IF EXISTS highlights_fts_au;
DROP TRIGGER IF EXISTS highlights_fts_ad;
DROP TABLE IF EXISTS highlights_fts;

CREATE VIRTUAL TABLE highlights_fts USING fts5(
    quote_text,
    note_markdown,
    content='highlights',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
);

INSERT INTO highlights_fts(highlights_fts) VALUES('rebuild');

CREATE TRIGGER highlights_fts_ai AFTER INSERT ON highlights BEGIN
    INSERT INTO highlights_fts(rowid, quote_text, note_markdown)
    VALUES (new.rowid, new.quote_text, new.note_markdown);
END;

CREATE TRIGGER highlights_fts_au AFTER UPDATE OF quote_text, note_markdown ON highlights
WHEN old.quote_text IS NOT new.quote_text
  OR old.note_markdown IS NOT new.note_markdown
BEGIN
    INSERT INTO highlights_fts(highlights_fts, rowid, quote_text, note_markdown)
    VALUES ('delete', old.rowid, old.quote_text, old.note_markdown);
    INSERT INTO highlights_fts(rowid, quote_text, note_markdown)
    VALUES (new.rowid, new.quote_text, new.note_markdown);
END;

CREATE TRIGGER highlights_fts_ad AFTER DELETE ON highlights BEGIN
    INSERT INTO highlights_fts(highlights_fts, rowid, quote_text, note_markdown)
    VALUES ('delete', old.rowid, old.quote_text, old.note_markdown);
END;

-- 1c. notes_fts (la columna se alinea con notes.tags_json para external-content FTS5)
DROP TRIGGER IF EXISTS notes_fts_ai;
DROP TRIGGER IF EXISTS notes_fts_au;
DROP TRIGGER IF EXISTS notes_fts_ad;
DROP TABLE IF EXISTS notes_fts;

CREATE VIRTUAL TABLE notes_fts USING fts5(
    title,
    content,
    folder,
    tags_json,
    content='notes',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
);

INSERT INTO notes_fts(notes_fts) VALUES('rebuild');

CREATE TRIGGER notes_fts_ai AFTER INSERT ON notes BEGIN
    INSERT INTO notes_fts(rowid, title, content, folder, tags_json)
    VALUES (new.rowid, new.title, new.content, new.folder, new.tags_json);
END;

CREATE TRIGGER notes_fts_au AFTER UPDATE OF title, content, folder, tags_json ON notes
WHEN old.title IS NOT new.title
  OR old.content IS NOT new.content
  OR old.folder IS NOT new.folder
  OR old.tags_json IS NOT new.tags_json
BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, title, content, folder, tags_json)
    VALUES ('delete', old.rowid, old.title, old.content, old.folder, old.tags_json);
    INSERT INTO notes_fts(rowid, title, content, folder, tags_json)
    VALUES (new.rowid, new.title, new.content, new.folder, new.tags_json);
END;

CREATE TRIGGER notes_fts_ad AFTER DELETE ON notes BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, title, content, folder, tags_json)
    VALUES ('delete', old.rowid, old.title, old.content, old.folder, old.tags_json);
END;

-- ============================================================================
-- 2. Índices compuestos y parciales para consultas en rutas calientes
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_highlights_created_at
    ON highlights(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_study_sessions_phase_started
    ON study_sessions(phase, started_at ASC);
CREATE INDEX IF NOT EXISTS idx_items_status_created_at
    ON items(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_finished_updated_at
    ON items(updated_at DESC) WHERE status = 'finished';
CREATE INDEX IF NOT EXISTS idx_items_favorite_created_at
    ON items(created_at DESC) WHERE is_favorite = 1;
CREATE INDEX IF NOT EXISTS idx_items_last_opened_nonnull
    ON items(last_opened_at DESC) WHERE last_opened_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_items_title_nocase
    ON items(title COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_items_sample_path
    ON items(file_path) WHERE file_path GLOB 'sample/*';

-- ============================================================================
-- 3. Eliminar índices redundantes o superados
-- ============================================================================

DROP INDEX IF EXISTS idx_items_file_hash;
DROP INDEX IF EXISTS idx_items_status;
DROP INDEX IF EXISTS idx_study_sessions_local_date;
DROP INDEX IF EXISTS idx_items_favorite;
DROP INDEX IF EXISTS idx_items_last_opened;

-- ============================================================================
-- 4. Acotar trigger de seguridad UPDATE de items a columnas validadas
-- ============================================================================

DROP TRIGGER IF EXISTS items_security_validate_update;

CREATE TRIGGER items_security_validate_update
BEFORE UPDATE OF file_path, cover_path, file_size, page_count, current_page, is_favorite ON items
BEGIN
    SELECT CASE
        WHEN (NEW.file_path NOT GLOB 'books/*' AND NEW.file_path NOT GLOB 'sample/*')
          OR NEW.file_path GLOB '*..*'
          OR NEW.file_path GLOB '*\*'
          OR NEW.file_path GLOB 'books/*/*'
          OR NEW.file_path GLOB 'sample/*/*'
          OR (NEW.file_path NOT GLOB '*.pdf' AND NEW.file_path NOT GLOB '*.epub')
        THEN RAISE(ABORT, 'Invalid items.file_path')
    END;
    SELECT CASE
        WHEN NEW.cover_path IS NOT NULL AND (
            NEW.cover_path NOT GLOB 'covers/*.webp'
            OR NEW.cover_path GLOB '*..*'
            OR NEW.cover_path GLOB '*\*'
            OR NEW.cover_path GLOB 'covers/*/*'
        )
        THEN RAISE(ABORT, 'Invalid items.cover_path')
    END;
    SELECT CASE
        WHEN NEW.file_size < 0 OR NEW.page_count < 0 OR NEW.current_page < 0 OR NEW.is_favorite NOT IN (0, 1)
        THEN RAISE(ABORT, 'Invalid numeric or boolean field on items')
    END;
END;
