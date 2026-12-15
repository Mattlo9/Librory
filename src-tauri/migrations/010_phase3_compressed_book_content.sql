-- 15. Fase 3: Compresión zstd del texto de libros + FTS5 contentless_delete=1
ALTER TABLE book_content_sections ADD COLUMN content_zstd BLOB;

-- Reemplazar triggers de 008 (triggers legacy bloqueaban content = '' y usaban content='book_content_sections')
DROP TRIGGER IF EXISTS book_content_sections_ai;
DROP TRIGGER IF EXISTS book_content_sections_au;
DROP TRIGGER IF EXISTS book_content_sections_ad;
DROP TRIGGER IF EXISTS trg_book_content_sections_validate_insert;
DROP TRIGGER IF EXISTS trg_book_content_sections_validate_update;

CREATE TRIGGER IF NOT EXISTS trg_book_content_sections_validate_insert
BEFORE INSERT ON book_content_sections
BEGIN
    SELECT CASE
        WHEN NEW.page_number <= 0
        THEN RAISE(ABORT, 'Invalid book_content_sections.page_number')
    END;
    SELECT CASE
        WHEN length(trim(NEW.content)) = 0
         AND (NEW.content_zstd IS NULL OR length(NEW.content_zstd) = 0)
        THEN RAISE(ABORT, 'Invalid book_content_sections.content')
    END;
END;

CREATE TRIGGER IF NOT EXISTS trg_book_content_sections_validate_update
BEFORE UPDATE OF page_number, content, content_zstd ON book_content_sections
BEGIN
    SELECT CASE
        WHEN NEW.page_number <= 0
        THEN RAISE(ABORT, 'Invalid book_content_sections.page_number')
    END;
    SELECT CASE
        WHEN length(trim(NEW.content)) = 0
         AND (NEW.content_zstd IS NULL OR length(NEW.content_zstd) = 0)
        THEN RAISE(ABORT, 'Invalid book_content_sections.content')
    END;
END;

-- Reconstruir índice FTS5 como contentless_delete=1 (evita duplicar texto plano sin comprimir; requiere SQLite >= 3.43)
DROP TABLE IF EXISTS book_content_fts;
CREATE VIRTUAL TABLE book_content_fts USING fts5(
    section_title,
    content,
    content='',
    contentless_delete=1,
    tokenize='unicode61 remove_diacritics 2'
);

-- Poblar FTS5 desde secciones existentes antes de la pasada de compresión zstd en Rust
INSERT INTO book_content_fts(rowid, section_title, content)
SELECT id, section_title, content
FROM book_content_sections
WHERE length(trim(content)) > 0;

CREATE TRIGGER IF NOT EXISTS book_content_sections_ad
AFTER DELETE ON book_content_sections
BEGIN
    DELETE FROM book_content_fts WHERE rowid = old.id;
END;
