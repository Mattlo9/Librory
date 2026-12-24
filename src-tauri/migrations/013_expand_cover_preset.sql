-- 13. Ampliar validación de items.cover_preset para admitir configuración v2 en JSON además del formato estilo:paleta

DROP TRIGGER IF EXISTS items_cover_preset_validate_insert;
DROP TRIGGER IF EXISTS items_cover_preset_validate_update;

CREATE TRIGGER IF NOT EXISTS items_cover_preset_validate_insert
BEFORE INSERT ON items
WHEN NEW.cover_preset IS NOT NULL
BEGIN
    SELECT CASE
        WHEN length(NEW.cover_preset) > 512
          OR instr(NEW.cover_preset, char(0)) > 0
          OR NOT (
              (
                  length(NEW.cover_preset) <= 64
                  AND NEW.cover_preset GLOB '[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*'
                  AND NEW.cover_preset NOT GLOB '*:*:*'
              )
              OR (
                  NEW.cover_preset GLOB '{"v":2,*'
                  AND NEW.cover_preset GLOB '*}'
              )
          )
        THEN RAISE(ABORT, 'Invalid items.cover_preset')
    END;
END;

CREATE TRIGGER IF NOT EXISTS items_cover_preset_validate_update
BEFORE UPDATE OF cover_preset ON items
WHEN NEW.cover_preset IS NOT NULL
BEGIN
    SELECT CASE
        WHEN length(NEW.cover_preset) > 512
          OR instr(NEW.cover_preset, char(0)) > 0
          OR NOT (
              (
                  length(NEW.cover_preset) <= 64
                  AND NEW.cover_preset GLOB '[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*'
                  AND NEW.cover_preset NOT GLOB '*:*:*'
              )
              OR (
                  NEW.cover_preset GLOB '{"v":2,*'
                  AND NEW.cover_preset GLOB '*}'
              )
          )
        THEN RAISE(ABORT, 'Invalid items.cover_preset')
    END;
END;
