-- 14. Fase 2: limpieza de índices redundantes, items.finished_at, índices de stats/búsqueda y alineación SRS

-- 1. Eliminar índices duplicados o superados
DROP INDEX IF EXISTS idx_book_content_sections_item;
DROP INDEX IF EXISTS idx_study_sessions_phase_date;
DROP INDEX IF EXISTS idx_items_finished_updated_at;
DROP INDEX IF EXISTS idx_flashcards_updated_at;
DROP INDEX IF EXISTS idx_flashcard_reviews_date;
DROP INDEX IF EXISTS idx_notes_item_id;

-- 2. Congelar fecha de finalización real en items (backfill histórico desde updated_at)
ALTER TABLE items ADD COLUMN finished_at TEXT;
UPDATE items
SET finished_at = updated_at
WHERE status = 'finished' AND finished_at IS NULL;

-- 3. Índices parciales y compuestos para rutas calientes (Stats SQL, Notas, Flashcards, Indexación/GC)
CREATE INDEX IF NOT EXISTS idx_items_finished_at
    ON items(finished_at DESC)
    WHERE status = 'finished' AND finished_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_items_local_books
    ON items(file_path)
    WHERE file_path GLOB 'books/*';
CREATE INDEX IF NOT EXISTS idx_study_sessions_focus_date
    ON study_sessions(local_date ASC, local_hour)
    WHERE phase = 'focus';
CREATE INDEX IF NOT EXISTS idx_flashcard_reviews_date_rating
    ON flashcard_reviews(local_date DESC, rating);
CREATE INDEX IF NOT EXISTS idx_notes_item_pinned_updated
    ON notes(item_id, is_pinned DESC, updated_at DESC)
    WHERE item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_flashcards_list_order
    ON flashcards(is_suspended ASC, due_date ASC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_flashcards_due_item
    ON flashcards(item_id, due_date ASC)
    WHERE is_suspended = 0 AND item_id IS NOT NULL;

-- 4. Alinear límites de flashcards con srs.rs sin reconstruir la tabla bajo FK
UPDATE flashcards SET interval_days = 3650 WHERE interval_days > 3650;
UPDATE flashcards SET ease_factor = 3.5 WHERE ease_factor > 3.5;

DROP TRIGGER IF EXISTS flashcards_security_validate_insert;
DROP TRIGGER IF EXISTS flashcards_security_validate_update;

CREATE TRIGGER flashcards_security_validate_insert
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
    SELECT CASE
        WHEN NEW.interval_days < 0 OR NEW.interval_days > 3650
        THEN RAISE(ABORT, 'Invalid flashcards.interval_days')
    END;
    SELECT CASE
        WHEN NEW.ease_factor < 1.3 OR NEW.ease_factor > 3.5
        THEN RAISE(ABORT, 'Invalid flashcards.ease_factor')
    END;
END;

CREATE TRIGGER flashcards_security_validate_update
BEFORE UPDATE OF due_date, page_number, front_markdown, interval_days, ease_factor ON flashcards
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
    SELECT CASE
        WHEN NEW.interval_days < 0 OR NEW.interval_days > 3650
        THEN RAISE(ABORT, 'Invalid flashcards.interval_days')
    END;
    SELECT CASE
        WHEN NEW.ease_factor < 1.3 OR NEW.ease_factor > 3.5
        THEN RAISE(ABORT, 'Invalid flashcards.ease_factor')
    END;
END;
