-- 15. Calificación (1-5), año de publicación y fecha de inicio de lectura en items
ALTER TABLE items ADD COLUMN rating INTEGER DEFAULT NULL;
ALTER TABLE items ADD COLUMN publication_year INTEGER DEFAULT NULL;
ALTER TABLE items ADD COLUMN started_at TEXT DEFAULT NULL;

-- Backfill conservador para recursos ya abiertos en lectura o terminados
UPDATE items
SET started_at = last_opened_at
WHERE status IN ('reading', 'finished')
  AND last_opened_at IS NOT NULL
  AND started_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_items_rating
    ON items(rating DESC, updated_at DESC)
    WHERE rating IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_items_publication_year
    ON items(publication_year DESC, title COLLATE NOCASE ASC)
    WHERE publication_year IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS items_rating_validate_insert
BEFORE INSERT ON items
WHEN NEW.rating IS NOT NULL
BEGIN
    SELECT CASE
        WHEN typeof(NEW.rating) != 'integer'
          OR NEW.rating < 1
          OR NEW.rating > 5
        THEN RAISE(ABORT, 'Invalid items.rating')
    END;
END;

CREATE TRIGGER IF NOT EXISTS items_rating_validate_update
BEFORE UPDATE OF rating ON items
WHEN NEW.rating IS NOT NULL
BEGIN
    SELECT CASE
        WHEN typeof(NEW.rating) != 'integer'
          OR NEW.rating < 1
          OR NEW.rating > 5
        THEN RAISE(ABORT, 'Invalid items.rating')
    END;
END;

CREATE TRIGGER IF NOT EXISTS items_publication_year_validate_insert
BEFORE INSERT ON items
WHEN NEW.publication_year IS NOT NULL
BEGIN
    SELECT CASE
        WHEN typeof(NEW.publication_year) != 'integer'
          OR NEW.publication_year < 1
          OR NEW.publication_year > 2100
        THEN RAISE(ABORT, 'Invalid items.publication_year')
    END;
END;

CREATE TRIGGER IF NOT EXISTS items_publication_year_validate_update
BEFORE UPDATE OF publication_year ON items
WHEN NEW.publication_year IS NOT NULL
BEGIN
    SELECT CASE
        WHEN typeof(NEW.publication_year) != 'integer'
          OR NEW.publication_year < 1
          OR NEW.publication_year > 2100
        THEN RAISE(ABORT, 'Invalid items.publication_year')
    END;
END;

CREATE TRIGGER IF NOT EXISTS items_started_at_validate_insert
BEFORE INSERT ON items
WHEN NEW.started_at IS NOT NULL
BEGIN
    SELECT CASE
        WHEN length(trim(NEW.started_at)) = 0
          OR length(NEW.started_at) > 64
          OR instr(NEW.started_at, char(0)) > 0
        THEN RAISE(ABORT, 'Invalid items.started_at')
    END;
END;

CREATE TRIGGER IF NOT EXISTS items_started_at_validate_update
BEFORE UPDATE OF started_at ON items
WHEN NEW.started_at IS NOT NULL
BEGIN
    SELECT CASE
        WHEN length(trim(NEW.started_at)) = 0
          OR length(NEW.started_at) > 64
          OR instr(NEW.started_at, char(0)) > 0
        THEN RAISE(ABORT, 'Invalid items.started_at')
    END;
END;
