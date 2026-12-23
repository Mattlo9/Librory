-- 11. Plantilla editorial dinámica opcional para portadas (estilo:paleta)
ALTER TABLE items ADD COLUMN cover_preset TEXT DEFAULT NULL;

CREATE TRIGGER IF NOT EXISTS items_cover_preset_validate_insert
BEFORE INSERT ON items
WHEN NEW.cover_preset IS NOT NULL
BEGIN
    SELECT CASE
        WHEN length(NEW.cover_preset) > 64
          OR NEW.cover_preset NOT GLOB '[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*'
          OR NEW.cover_preset GLOB '*:*:*'
        THEN RAISE(ABORT, 'Invalid items.cover_preset')
    END;
END;

CREATE TRIGGER IF NOT EXISTS items_cover_preset_validate_update
BEFORE UPDATE OF cover_preset ON items
WHEN NEW.cover_preset IS NOT NULL
BEGIN
    SELECT CASE
        WHEN length(NEW.cover_preset) > 64
          OR NEW.cover_preset NOT GLOB '[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*'
          OR NEW.cover_preset GLOB '*:*:*'
        THEN RAISE(ABORT, 'Invalid items.cover_preset')
    END;
END;
