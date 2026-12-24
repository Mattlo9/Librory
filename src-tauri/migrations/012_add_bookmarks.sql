-- 12. Marcadores (Bookmarks) con índice FTS5 de contenido externo y validación de integridad

CREATE TABLE IF NOT EXISTS bookmarks (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL CHECK (page_number > 0),
    location_cfi TEXT,
    title TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_item_page
    ON bookmarks(item_id, page_number ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_bookmarks_created_at
    ON bookmarks(created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS bookmarks_fts USING fts5(
    title,
    note,
    content='bookmarks',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS bookmarks_fts_ai AFTER INSERT ON bookmarks BEGIN
    INSERT INTO bookmarks_fts(rowid, title, note)
    VALUES (new.rowid, new.title, new.note);
END;

CREATE TRIGGER IF NOT EXISTS bookmarks_fts_au AFTER UPDATE OF title, note ON bookmarks
WHEN old.title IS NOT new.title
  OR old.note IS NOT new.note
BEGIN
    INSERT INTO bookmarks_fts(bookmarks_fts, rowid, title, note)
    VALUES ('delete', old.rowid, old.title, old.note);
    INSERT INTO bookmarks_fts(rowid, title, note)
    VALUES (new.rowid, new.title, new.note);
END;

CREATE TRIGGER IF NOT EXISTS bookmarks_fts_ad AFTER DELETE ON bookmarks BEGIN
    INSERT INTO bookmarks_fts(bookmarks_fts, rowid, title, note)
    VALUES ('delete', old.rowid, old.title, old.note);
END;

CREATE TRIGGER IF NOT EXISTS bookmarks_security_validate_insert
BEFORE INSERT ON bookmarks
BEGIN
    SELECT CASE
        WHEN NEW.page_number <= 0
            THEN RAISE(ABORT, 'invalid_bookmark_page')
        WHEN length(NEW.title) > 512
            THEN RAISE(ABORT, 'bookmark_title_too_long')
        WHEN length(NEW.note) > 16384
            THEN RAISE(ABORT, 'bookmark_note_too_long')
        WHEN NEW.location_cfi IS NOT NULL AND length(NEW.location_cfi) > 8192
            THEN RAISE(ABORT, 'bookmark_cfi_too_long')
    END;
END;

CREATE TRIGGER IF NOT EXISTS bookmarks_security_validate_update
BEFORE UPDATE OF page_number, title, note, location_cfi ON bookmarks
BEGIN
    SELECT CASE
        WHEN NEW.page_number <= 0
            THEN RAISE(ABORT, 'invalid_bookmark_page')
        WHEN length(NEW.title) > 512
            THEN RAISE(ABORT, 'bookmark_title_too_long')
        WHEN length(NEW.note) > 16384
            THEN RAISE(ABORT, 'bookmark_note_too_long')
        WHEN NEW.location_cfi IS NOT NULL AND length(NEW.location_cfi) > 8192
            THEN RAISE(ABORT, 'bookmark_cfi_too_long')
    END;
END;
