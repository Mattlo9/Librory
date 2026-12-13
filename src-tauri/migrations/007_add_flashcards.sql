-- 12. Flashcards SRS (SM-2) a partir de subrayados y repaso diario
CREATE TABLE IF NOT EXISTS flashcards (
    id TEXT PRIMARY KEY,
    highlight_id TEXT REFERENCES highlights(id) ON DELETE SET NULL,
    item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
    card_type TEXT NOT NULL DEFAULT 'qa'
        CHECK (card_type IN ('qa', 'cloze', 'recall')),
    front_markdown TEXT NOT NULL,
    back_markdown TEXT NOT NULL DEFAULT '',
    source_quote TEXT NOT NULL DEFAULT '',
    page_number INTEGER,
    highlight_color TEXT
        CHECK (highlight_color IS NULL OR highlight_color IN ('amber', 'sage', 'clay', 'slate')),
    state TEXT NOT NULL DEFAULT 'new'
        CHECK (state IN ('new', 'learning', 'review', 'relearning')),
    due_date TEXT NOT NULL,
    interval_days INTEGER NOT NULL DEFAULT 0
        CHECK (interval_days >= 0 AND interval_days <= 36500),
    ease_factor REAL NOT NULL DEFAULT 2.5
        CHECK (ease_factor >= 1.3 AND ease_factor <= 5.0),
    repetitions INTEGER NOT NULL DEFAULT 0
        CHECK (repetitions >= 0),
    lapses INTEGER NOT NULL DEFAULT 0
        CHECK (lapses >= 0),
    is_suspended INTEGER NOT NULL DEFAULT 0
        CHECK (is_suspended IN (0, 1)),
    last_reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS flashcard_reviews (
    id TEXT PRIMARY KEY,
    flashcard_id TEXT NOT NULL REFERENCES flashcards(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK (rating IN (1, 2, 3, 4)),
    prev_interval_days INTEGER NOT NULL DEFAULT 0 CHECK (prev_interval_days >= 0),
    next_interval_days INTEGER NOT NULL DEFAULT 0 CHECK (next_interval_days >= 0),
    prev_ease_factor REAL NOT NULL DEFAULT 2.5,
    next_ease_factor REAL NOT NULL DEFAULT 2.5,
    review_duration_ms INTEGER NOT NULL DEFAULT 0
        CHECK (review_duration_ms >= 0 AND review_duration_ms <= 3600000),
    local_date TEXT NOT NULL,
    reviewed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Índices para cola diaria de pendientes, búsqueda por recurso/subrayado e historial
CREATE INDEX IF NOT EXISTS idx_flashcards_due_active
    ON flashcards(due_date ASC, created_at ASC)
    WHERE is_suspended = 0;
CREATE INDEX IF NOT EXISTS idx_flashcards_item_id
    ON flashcards(item_id);
CREATE INDEX IF NOT EXISTS idx_flashcards_highlight_id
    ON flashcards(highlight_id)
    WHERE highlight_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_flashcards_updated_at
    ON flashcards(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_flashcard_reviews_date
    ON flashcard_reviews(local_date DESC);
CREATE INDEX IF NOT EXISTS idx_flashcard_reviews_card
    ON flashcard_reviews(flashcard_id, reviewed_at DESC);

-- Búsqueda de texto completo (FTS5) con contenido externo
CREATE VIRTUAL TABLE IF NOT EXISTS flashcards_fts USING fts5(
    front_markdown,
    back_markdown,
    source_quote,
    content='flashcards',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS flashcards_fts_ai AFTER INSERT ON flashcards BEGIN
    INSERT INTO flashcards_fts(rowid, front_markdown, back_markdown, source_quote)
    VALUES (new.rowid, new.front_markdown, new.back_markdown, new.source_quote);
END;

CREATE TRIGGER IF NOT EXISTS flashcards_fts_au AFTER UPDATE OF front_markdown, back_markdown, source_quote ON flashcards
WHEN old.front_markdown IS NOT new.front_markdown
  OR old.back_markdown IS NOT new.back_markdown
  OR old.source_quote IS NOT new.source_quote
BEGIN
    INSERT INTO flashcards_fts(flashcards_fts, rowid, front_markdown, back_markdown, source_quote)
    VALUES ('delete', old.rowid, old.front_markdown, old.back_markdown, old.source_quote);
    INSERT INTO flashcards_fts(rowid, front_markdown, back_markdown, source_quote)
    VALUES (new.rowid, new.front_markdown, new.back_markdown, new.source_quote);
END;

CREATE TRIGGER IF NOT EXISTS flashcards_fts_ad AFTER DELETE ON flashcards BEGIN
    INSERT INTO flashcards_fts(flashcards_fts, rowid, front_markdown, back_markdown, source_quote)
    VALUES ('delete', old.rowid, old.front_markdown, old.back_markdown, old.source_quote);
END;

-- Validaciones de integridad y seguridad en triggers
CREATE TRIGGER IF NOT EXISTS flashcards_security_validate_insert
BEFORE INSERT ON flashcards
BEGIN
    SELECT CASE
        WHEN NEW.due_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
        THEN RAISE(ABORT, 'Invalid flashcards.due_date')
    END;
    SELECT CASE
        WHEN NEW.page_number IS NOT NULL AND NEW.page_number <= 0
        THEN RAISE(ABORT, 'Invalid flashcards.page_number')
    END;
    SELECT CASE
        WHEN length(trim(NEW.front_markdown)) = 0
        THEN RAISE(ABORT, 'Invalid flashcards.front_markdown')
    END;
END;

CREATE TRIGGER IF NOT EXISTS flashcards_security_validate_update
BEFORE UPDATE OF due_date, page_number, front_markdown ON flashcards
BEGIN
    SELECT CASE
        WHEN NEW.due_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
        THEN RAISE(ABORT, 'Invalid flashcards.due_date')
    END;
    SELECT CASE
        WHEN NEW.page_number IS NOT NULL AND NEW.page_number <= 0
        THEN RAISE(ABORT, 'Invalid flashcards.page_number')
    END;
    SELECT CASE
        WHEN length(trim(NEW.front_markdown)) = 0
        THEN RAISE(ABORT, 'Invalid flashcards.front_markdown')
    END;
END;

CREATE TRIGGER IF NOT EXISTS flashcard_reviews_security_validate_insert
BEFORE INSERT ON flashcard_reviews
BEGIN
    SELECT CASE
        WHEN NEW.local_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
        THEN RAISE(ABORT, 'Invalid flashcard_reviews.local_date')
    END;
END;
