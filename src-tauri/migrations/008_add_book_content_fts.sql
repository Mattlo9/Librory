-- 13. Índice full-text del contenido completo de libros (PDF y EPUB)
CREATE TABLE IF NOT EXISTS book_content_sections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL CHECK (page_number > 0),
    section_title TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    UNIQUE (item_id, page_number)
);

CREATE TABLE IF NOT EXISTS book_index_status (
    item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'indexed', 'empty', 'error')),
    section_count INTEGER NOT NULL DEFAULT 0 CHECK (section_count >= 0),
    word_count INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),
    error_message TEXT NOT NULL DEFAULT '',
    indexed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_book_content_sections_item
    ON book_content_sections(item_id, page_number);

CREATE INDEX IF NOT EXISTS idx_book_index_status_state
    ON book_index_status(status);

-- Búsqueda de texto completo (FTS5) con contenido externo e insensible a acentos
CREATE VIRTUAL TABLE IF NOT EXISTS book_content_fts USING fts5(
    section_title,
    content,
    content='book_content_sections',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS book_content_sections_ai AFTER INSERT ON book_content_sections BEGIN
    INSERT INTO book_content_fts(rowid, section_title, content)
    VALUES (new.id, new.section_title, new.content);
END;

CREATE TRIGGER IF NOT EXISTS book_content_sections_au AFTER UPDATE OF section_title, content ON book_content_sections
WHEN old.section_title IS NOT new.section_title
  OR old.content IS NOT new.content
BEGIN
    INSERT INTO book_content_fts(book_content_fts, rowid, section_title, content)
    VALUES ('delete', old.id, old.section_title, old.content);
    INSERT INTO book_content_fts(rowid, section_title, content)
    VALUES (new.id, new.section_title, new.content);
END;

CREATE TRIGGER IF NOT EXISTS book_content_sections_ad AFTER DELETE ON book_content_sections BEGIN
    INSERT INTO book_content_fts(book_content_fts, rowid, section_title, content)
    VALUES ('delete', old.id, old.section_title, old.content);
END;

-- Validaciones de integridad y seguridad en triggers
CREATE TRIGGER IF NOT EXISTS trg_book_content_sections_validate_insert
BEFORE INSERT ON book_content_sections
BEGIN
    SELECT CASE
        WHEN NEW.page_number <= 0
        THEN RAISE(ABORT, 'Invalid book_content_sections.page_number')
    END;
    SELECT CASE
        WHEN length(trim(NEW.content)) = 0
        THEN RAISE(ABORT, 'Invalid book_content_sections.content')
    END;
END;

CREATE TRIGGER IF NOT EXISTS trg_book_content_sections_validate_update
BEFORE UPDATE OF page_number, content ON book_content_sections
BEGIN
    SELECT CASE
        WHEN NEW.page_number <= 0
        THEN RAISE(ABORT, 'Invalid book_content_sections.page_number')
    END;
    SELECT CASE
        WHEN length(trim(NEW.content)) = 0
        THEN RAISE(ABORT, 'Invalid book_content_sections.content')
    END;
END;
