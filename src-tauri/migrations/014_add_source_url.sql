-- 14. URL de origen opcional para artículos web guardados offline (Read-it-later)
ALTER TABLE items ADD COLUMN source_url TEXT DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_items_source_url
    ON items(source_url)
    WHERE source_url IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS items_source_url_validate_insert
BEFORE INSERT ON items
WHEN NEW.source_url IS NOT NULL
BEGIN
    SELECT CASE
        WHEN length(NEW.source_url) > 2048
          OR instr(NEW.source_url, char(0)) > 0
          OR (
              NEW.source_url NOT GLOB 'http://*'
              AND NEW.source_url NOT GLOB 'https://*'
          )
        THEN RAISE(ABORT, 'Invalid items.source_url')
    END;
END;

CREATE TRIGGER IF NOT EXISTS items_source_url_validate_update
BEFORE UPDATE OF source_url ON items
WHEN NEW.source_url IS NOT NULL
BEGIN
    SELECT CASE
        WHEN length(NEW.source_url) > 2048
          OR instr(NEW.source_url, char(0)) > 0
          OR (
              NEW.source_url NOT GLOB 'http://*'
              AND NEW.source_url NOT GLOB 'https://*'
          )
        THEN RAISE(ABORT, 'Invalid items.source_url')
    END;
END;
