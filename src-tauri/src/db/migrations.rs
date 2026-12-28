use crate::db::repos::{
    validate_file_format, validate_flashcard_type, validate_highlight_color, validate_item_status,
    validate_item_type, validate_pomodoro_phase, validate_shelf_category,
};
use crate::error::AppError;
use crate::validation::{
    validate_cover_preset, validate_cover_relative_path, validate_external_http_url,
    validate_hex_color, validate_iso_date_key, validate_item_file_path, validate_item_id,
    validate_item_rating, validate_publication_year,
};
use rusqlite::config::DbConfig;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256, Sha384};
use std::collections::{HashMap, HashSet};

const INITIAL_SCHEMA_SQL: &str = include_str!("../../migrations/001_initial_schema.sql");
const ADD_FAVORITES_SQL: &str = include_str!("../../migrations/002_add_favorites.sql");
const ADD_STUDY_SESSIONS_SQL: &str = include_str!("../../migrations/003_add_study_sessions.sql");
const ADD_NOTES_SQL: &str = include_str!("../../migrations/004_add_notes.sql");
const SECURITY_HARDENING_SQL: &str = include_str!("../../migrations/005_security_hardening.sql");
const PERFORMANCE_INDEXES_AND_FTS_SQL: &str =
    include_str!("../../migrations/006_performance_indexes_and_fts.sql");
const ADD_FLASHCARDS_SQL: &str = include_str!("../../migrations/007_add_flashcards.sql");
const ADD_BOOK_CONTENT_FTS_SQL: &str =
    include_str!("../../migrations/008_add_book_content_fts.sql");
const PHASE2_SCHEMA_AND_INDEXES_SQL: &str =
    include_str!("../../migrations/009_phase2_schema_and_indexes.sql");
const PHASE3_COMPRESSED_BOOK_CONTENT_SQL: &str =
    include_str!("../../migrations/010_phase3_compressed_book_content.sql");
const ADD_COVER_PRESET_SQL: &str = include_str!("../../migrations/011_add_cover_preset.sql");
const ADD_BOOKMARKS_SQL: &str = include_str!("../../migrations/012_add_bookmarks.sql");
const EXPAND_COVER_PRESET_SQL: &str = include_str!("../../migrations/013_expand_cover_preset.sql");
const ADD_SOURCE_URL_SQL: &str = include_str!("../../migrations/014_add_source_url.sql");
const ADD_RATING_YEAR_STARTED_AT_SQL: &str =
    include_str!("../../migrations/015_add_rating_year_started_at.sql");
const PERFORMANCE_REDESIGN_SQL: &str =
    include_str!("../../migrations/016_performance_redesign.sql");

pub const WRITER_STMT_CACHE_CAPACITY: usize = 128;
pub const READER_STMT_CACHE_CAPACITY: usize = 128;

pub struct MigrationSpec {
    pub version: i64,
    pub description: &'static str,
    pub sql: &'static str,
}

pub fn migration_specs() -> Vec<MigrationSpec> {
    vec![
        MigrationSpec {
            version: 1,
            description: "initial_schema_and_fts5",
            sql: INITIAL_SCHEMA_SQL,
        },
        MigrationSpec {
            version: 2,
            description: "add_items_favorites",
            sql: ADD_FAVORITES_SQL,
        },
        MigrationSpec {
            version: 3,
            description: "add_study_sessions",
            sql: ADD_STUDY_SESSIONS_SQL,
        },
        MigrationSpec {
            version: 4,
            description: "add_markdown_notes_and_fts5",
            sql: ADD_NOTES_SQL,
        },
        MigrationSpec {
            version: 5,
            description: "security_integrity_constraints",
            sql: SECURITY_HARDENING_SQL,
        },
        MigrationSpec {
            version: 6,
            description: "performance_indexes_and_external_content_fts5",
            sql: PERFORMANCE_INDEXES_AND_FTS_SQL,
        },
        MigrationSpec {
            version: 7,
            description: "add_flashcards_srs_and_fts5",
            sql: ADD_FLASHCARDS_SQL,
        },
        MigrationSpec {
            version: 8,
            description: "add_book_content_full_text_search",
            sql: ADD_BOOK_CONTENT_FTS_SQL,
        },
        MigrationSpec {
            version: 9,
            description: "phase2_schema_and_indexes",
            sql: PHASE2_SCHEMA_AND_INDEXES_SQL,
        },
        MigrationSpec {
            version: 10,
            description: "phase3_compressed_book_content",
            sql: PHASE3_COMPRESSED_BOOK_CONTENT_SQL,
        },
        MigrationSpec {
            version: 11,
            description: "add_item_cover_preset",
            sql: ADD_COVER_PRESET_SQL,
        },
        MigrationSpec {
            version: 12,
            description: "add_bookmarks_and_fts5",
            sql: ADD_BOOKMARKS_SQL,
        },
        MigrationSpec {
            version: 13,
            description: "expand_cover_preset_options",
            sql: EXPAND_COVER_PRESET_SQL,
        },
        MigrationSpec {
            version: 14,
            description: "add_item_source_url",
            sql: ADD_SOURCE_URL_SQL,
        },
        MigrationSpec {
            version: 15,
            description: "add_item_rating_year_started_at",
            sql: ADD_RATING_YEAR_STARTED_AT_SQL,
        },
        MigrationSpec {
            version: 16,
            description: "performance_redesign_indexes_and_note_links",
            sql: PERFORMANCE_REDESIGN_SQL,
        },
    ]
}

fn sha256_lf_normalized(sql: &str) -> Vec<u8> {
    let normalized = sql.replace("\r\n", "\n");
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hasher.finalize().to_vec()
}

fn sha256_crlf_normalized(sql: &str) -> Vec<u8> {
    let normalized = sql.replace("\r\n", "\n").replace('\n', "\r\n");
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hasher.finalize().to_vec()
}

fn sha384_lf_normalized(sql: &str) -> Vec<u8> {
    let normalized = sql.replace("\r\n", "\n");
    let mut hasher = Sha384::new();
    hasher.update(normalized.as_bytes());
    hasher.finalize().to_vec()
}

fn sha384_crlf_normalized(sql: &str) -> Vec<u8> {
    let normalized = sql.replace("\r\n", "\n").replace('\n', "\r\n");
    let mut hasher = Sha384::new();
    hasher.update(normalized.as_bytes());
    hasher.finalize().to_vec()
}

fn matches_known_migration_checksum(stored: &[u8], sql: &str, canonical_sha256_lf: &[u8]) -> bool {
    if stored == canonical_sha256_lf {
        return true;
    }
    // Historical databases may store:
    // - SHA-256 over CRLF SQL (Windows builds of rusqlite runner in v0.4.0–v0.4.2)
    // - SHA-384 over LF or CRLF SQL (legacy tauri-plugin-sql / sqlx runner in v0.1–v0.3)
    match stored.len() {
        32 => stored == sha256_crlf_normalized(sql).as_slice(),
        48 => {
            stored == sha384_lf_normalized(sql).as_slice()
                || stored == sha384_crlf_normalized(sql).as_slice()
        }
        _ => false,
    }
}

pub fn latest_schema_version() -> i64 {
    migration_specs()
        .into_iter()
        .map(|s| s.version)
        .max()
        .unwrap_or(0)
}

/// Validates on a read-only connection that the database belongs to Librory, contains all core
/// tables, has no migrations from a newer app version, and matches known checksums.
pub fn verify_migration_compatibility(conn: &Connection) -> Result<i64, AppError> {
    const REQUIRED_TABLES: [&str; 7] = [
        "items",
        "shelves",
        "tags",
        "highlights",
        "notes",
        "flashcards",
        "_sqlx_migrations",
    ];
    for table_name in REQUIRED_TABLES {
        let exists: i64 = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                params![table_name],
                |row| row.get(0),
            )
            .map_err(|err| {
                AppError::from_sqlite("Error inspeccionando tablas del respaldo", err)
            })?;
        if exists == 0 {
            return Err(AppError::validation(
                "El archivo no es una base de datos válida de Librory.",
            ));
        }
    }

    let applied: Vec<(i64, Vec<u8>, i64)> = {
        let mut stmt = conn
            .prepare("SELECT version, checksum, success FROM _sqlx_migrations ORDER BY version")
            .map_err(|err| {
                AppError::from_sqlite("Error consultando migraciones del respaldo", err)
            })?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, Vec<u8>>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })
            .map_err(|err| AppError::from_sqlite("Error leyendo migraciones del respaldo", err))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error iterando migraciones del respaldo", err))?;
        rows
    };

    if applied.is_empty() {
        return Err(AppError::validation(
            "El archivo no es una base de datos válida de Librory.",
        ));
    }

    let latest = latest_schema_version();
    let specs = migration_specs();
    let mut seen_versions = HashSet::with_capacity(applied.len());
    let mut max_version = 0i64;

    for (version, stored_checksum, success) in applied {
        if success != 1 {
            return Err(AppError::validation(
                "El historial de migraciones del respaldo contiene entradas inválidas o incompletas.",
            ));
        }
        if version <= 0 {
            return Err(AppError::validation(
                "El historial de migraciones del respaldo contiene versiones inválidas.",
            ));
        }
        if version > latest {
            return Err(AppError::validation(format!(
                "Este respaldo fue creado con una versión más reciente de Librory (esquema v{version}). Actualiza Librory antes de restaurarlo."
            )));
        }
        if !seen_versions.insert(version) {
            return Err(AppError::validation(
                "El historial de migraciones del respaldo contiene versiones duplicadas.",
            ));
        }
        let Some(spec) = specs.iter().find(|s| s.version == version) else {
            return Err(AppError::validation(
                "El historial de migraciones del respaldo contiene una versión desconocida.",
            ));
        };
        let canonical_checksum = sha256_lf_normalized(spec.sql);
        if !matches_known_migration_checksum(&stored_checksum, spec.sql, &canonical_checksum) {
            return Err(AppError::database(format!(
                "Checksum incompatible para migración {version} en el respaldo."
            )));
        }
        if version > max_version {
            max_version = version;
        }
    }

    if max_version < 1 || seen_versions.len() as i64 != max_version {
        return Err(AppError::validation(
            "El historial de migraciones del respaldo es discontinuo o está incompleto.",
        ));
    }
    for expected in 1..=max_version {
        if !seen_versions.contains(&expected) {
            return Err(AppError::validation(format!(
                "Falta la migración {expected} en el historial del respaldo."
            )));
        }
    }

    Ok(max_version)
}

type SchemaObjectRow = (String, String, String, Option<String>);

fn load_schema_objects(conn: &Connection) -> Result<Vec<SchemaObjectRow>, AppError> {
    let mut stmt = conn
        .prepare(
            "SELECT type, name, tbl_name, sql
             FROM sqlite_master
             WHERE name NOT LIKE 'sqlite_%'
             ORDER BY type, name",
        )
        .map_err(|err| AppError::from_sqlite("Error inspeccionando esquema SQLite", err))?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(|err| AppError::from_sqlite("Error leyendo esquema SQLite", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error iterando esquema SQLite", err))?;
    Ok(rows)
}

/// Collapses ASCII/Unicode whitespace and strips `--` line comments outside single-quoted
/// SQL string literals so trigger/index SQL comparison is stable across LF/CRLF line endings.
fn normalize_sql_definition(sql: &str) -> String {
    let mut out = String::with_capacity(sql.len());
    let mut chars = sql.chars().peekable();
    let mut in_single_quote = false;
    let mut pending_space = false;

    while let Some(ch) = chars.next() {
        if in_single_quote {
            out.push(ch);
            if ch == '\'' {
                if chars.peek() == Some(&'\'') {
                    if let Some(escaped) = chars.next() {
                        out.push(escaped);
                    }
                } else {
                    in_single_quote = false;
                }
            }
            continue;
        }

        if ch == '-' && chars.peek() == Some(&'-') {
            chars.next();
            for comment_ch in chars.by_ref() {
                if comment_ch == '\n' {
                    break;
                }
            }
            pending_space = true;
            continue;
        }

        if ch.is_whitespace() {
            pending_space = true;
            continue;
        }

        if pending_space && !out.is_empty() {
            out.push(' ');
        }
        pending_space = false;
        out.push(ch);
        if ch == '\'' {
            in_single_quote = true;
        }
    }

    out.trim_end_matches(';').trim().to_string()
}

fn verify_restored_schema_matches_reference(conn: &Connection) -> Result<(), AppError> {
    let mut reference_conn = Connection::open_in_memory()
        .map_err(|err| AppError::from_sqlite("Error creando esquema de referencia", err))?;
    configure_and_migrate_connection(&mut reference_conn)?;

    let ref_objects = load_schema_objects(&reference_conn)?;
    let restored_objects = load_schema_objects(conn)?;

    let mut ref_map: HashMap<(String, String), (String, Option<String>)> =
        HashMap::with_capacity(ref_objects.len());
    for (obj_type, name, tbl_name, sql) in ref_objects {
        ref_map.insert((obj_type, name), (tbl_name, sql));
    }

    let mut restored_keys: HashSet<(String, String)> =
        HashSet::with_capacity(restored_objects.len());
    for (obj_type, name, tbl_name, sql) in restored_objects {
        if obj_type.eq_ignore_ascii_case("view") {
            return Err(AppError::validation(
                "El respaldo contiene vistas SQL no autorizadas.",
            ));
        }
        let key = (obj_type.clone(), name.clone());
        let Some((ref_tbl_name, ref_sql)) = ref_map.get(&key) else {
            return Err(AppError::validation(format!(
                "El respaldo contiene un objeto de esquema no autorizado ({obj_type}: {name})."
            )));
        };
        if ref_tbl_name != &tbl_name {
            return Err(AppError::validation(format!(
                "El objeto de esquema '{name}' apunta a una tabla inesperada en el respaldo."
            )));
        }
        if obj_type == "trigger" || obj_type == "index" {
            let expected_norm = normalize_sql_definition(ref_sql.as_deref().unwrap_or(""));
            let actual_norm = normalize_sql_definition(sql.as_deref().unwrap_or(""));
            if expected_norm != actual_norm {
                return Err(AppError::validation(format!(
                    "La definición de seguridad de '{name}' ha sido alterada en el respaldo."
                )));
            }
        }
        restored_keys.insert(key);
    }

    for (obj_type, name) in ref_map.keys() {
        if !restored_keys.contains(&(obj_type.clone(), name.clone())) {
            return Err(AppError::validation(format!(
                "Falta un objeto de esquema obligatorio en el respaldo ({obj_type}: {name})."
            )));
        }
    }

    Ok(())
}

fn verify_restored_row_invariants(conn: &Connection) -> Result<(), AppError> {
    // items
    {
        struct ItemIntegrityRow {
            id: String,
            item_type: String,
            status: String,
            file_path: String,
            cover_path: Option<String>,
            cover_preset: Option<String>,
            source_url: Option<String>,
            file_format: String,
            file_hash: Option<String>,
            file_size: i64,
            page_count: i64,
            current_page: i64,
            is_favorite: i64,
            rating: Option<i64>,
            publication_year: Option<i64>,
        }
        let mut stmt = conn
            .prepare(
                "SELECT id, type, status, file_path, cover_path, cover_preset, source_url,
                        file_format, file_hash, file_size, page_count, current_page,
                        is_favorite, rating, publication_year
                 FROM items",
            )
            .map_err(|err| AppError::from_sqlite("Error validando filas de items", err))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ItemIntegrityRow {
                    id: r.get(0)?,
                    item_type: r.get(1)?,
                    status: r.get(2)?,
                    file_path: r.get(3)?,
                    cover_path: r.get(4)?,
                    cover_preset: r.get(5)?,
                    source_url: r.get(6)?,
                    file_format: r.get(7)?,
                    file_hash: r.get(8)?,
                    file_size: r.get(9)?,
                    page_count: r.get(10)?,
                    current_page: r.get(11)?,
                    is_favorite: r.get(12)?,
                    rating: r.get(13)?,
                    publication_year: r.get(14)?,
                })
            })
            .map_err(|err| AppError::from_sqlite("Error leyendo filas de items", err))?;

        for row in rows {
            let item =
                row.map_err(|err| AppError::from_sqlite("Error iterando filas de items", err))?;

            validate_item_id(&item.id).map_err(|_| {
                AppError::validation("El respaldo contiene un ID de recurso inválido.")
            })?;
            validate_item_type(&item.item_type)?;
            validate_item_status(&item.status)?;
            validate_item_file_path(&item.file_path).map_err(|_| {
                AppError::validation("El respaldo contiene una ruta de libro no válida.")
            })?;
            if let Some(ref cover) = item.cover_path {
                validate_cover_relative_path(cover).map_err(|_| {
                    AppError::validation("El respaldo contiene una ruta de portada no válida.")
                })?;
            }
            if let Some(ref preset) = item.cover_preset {
                validate_cover_preset(preset).map_err(|_| {
                    AppError::validation("El respaldo contiene una plantilla de portada no válida.")
                })?;
            }
            if let Some(ref url) = item.source_url {
                validate_external_http_url(url).map_err(|_| {
                    AppError::validation("El respaldo contiene una URL de origen no permitida.")
                })?;
            }
            validate_file_format(&item.file_format)?;
            if let Some(ref hash) = item.file_hash {
                if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(AppError::validation(
                        "El respaldo contiene una huella SHA-256 inválida en items.",
                    ));
                }
            }
            if item.file_size < 0
                || item.page_count < 0
                || item.current_page < 0
                || (item.is_favorite != 0 && item.is_favorite != 1)
            {
                return Err(AppError::validation(
                    "El respaldo contiene valores numéricos o booleanos inválidos en items.",
                ));
            }
            if let Some(r) = item.rating {
                validate_item_rating(r).map_err(|_| {
                    AppError::validation("El respaldo contiene una calificación inválida en items.")
                })?;
            }
            if let Some(y) = item.publication_year {
                validate_publication_year(y).map_err(|_| {
                    AppError::validation(
                        "El respaldo contiene un año de publicación inválido en items.",
                    )
                })?;
            }
        }
    }

    // tags
    {
        let mut stmt = conn
            .prepare("SELECT color FROM tags WHERE color IS NOT NULL")
            .map_err(|err| AppError::from_sqlite("Error validando filas de tags", err))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|err| AppError::from_sqlite("Error leyendo filas de tags", err))?;
        for row in rows {
            let color =
                row.map_err(|err| AppError::from_sqlite("Error iterando filas de tags", err))?;
            validate_hex_color(&color).map_err(|_| {
                AppError::validation("El respaldo contiene un color inválido en tags.")
            })?;
        }
    }

    // highlights
    {
        let mut stmt = conn
            .prepare("SELECT color, page_number FROM highlights")
            .map_err(|err| AppError::from_sqlite("Error validando filas de highlights", err))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?))
            })
            .map_err(|err| AppError::from_sqlite("Error leyendo filas de highlights", err))?;
        for row in rows {
            let (color, page_number) = row
                .map_err(|err| AppError::from_sqlite("Error iterando filas de highlights", err))?;
            validate_highlight_color(&color)?;
            if page_number.is_some_and(|p| p < 1) {
                return Err(AppError::validation(
                    "El respaldo contiene un número de página inválido en highlights.",
                ));
            }
        }
    }

    // notes
    {
        let mut stmt = conn
            .prepare("SELECT tags_json, is_pinned FROM notes")
            .map_err(|err| AppError::from_sqlite("Error validando filas de notes", err))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .map_err(|err| AppError::from_sqlite("Error leyendo filas de notes", err))?;
        for row in rows {
            let (tags_json, is_pinned) =
                row.map_err(|err| AppError::from_sqlite("Error iterando filas de notes", err))?;
            let valid_tags =
                serde_json::from_str::<serde_json::Value>(&tags_json).is_ok_and(|v| v.is_array());
            if !valid_tags || (is_pinned != 0 && is_pinned != 1) {
                return Err(AppError::validation(
                    "El respaldo contiene metadatos inválidos en notes.",
                ));
            }
        }
    }

    // shelves
    {
        let mut stmt = conn
            .prepare("SELECT id, parent_id, category FROM shelves")
            .map_err(|err| AppError::from_sqlite("Error validando filas de shelves", err))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|err| AppError::from_sqlite("Error leyendo filas de shelves", err))?;
        for row in rows {
            let (id, parent_id, category) =
                row.map_err(|err| AppError::from_sqlite("Error iterando filas de shelves", err))?;
            validate_shelf_category(&category)?;
            if parent_id.as_deref() == Some(id.as_str()) {
                return Err(AppError::validation(
                    "El respaldo contiene una estantería autorreferenciada.",
                ));
            }
        }
    }

    // flashcards
    {
        struct FlashcardIntegrityRow {
            card_type: String,
            state: String,
            ease_factor: f64,
            interval_days: i64,
            repetitions: i64,
            lapses: i64,
            is_suspended: i64,
            page_number: Option<i64>,
            highlight_color: Option<String>,
            due_date: String,
            front_markdown: String,
        }
        let mut stmt = conn
            .prepare(
                "SELECT card_type, state, ease_factor, interval_days, repetitions, lapses,
                        is_suspended, page_number, highlight_color, due_date, front_markdown
                 FROM flashcards",
            )
            .map_err(|err| AppError::from_sqlite("Error validando filas de flashcards", err))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(FlashcardIntegrityRow {
                    card_type: r.get(0)?,
                    state: r.get(1)?,
                    ease_factor: r.get(2)?,
                    interval_days: r.get(3)?,
                    repetitions: r.get(4)?,
                    lapses: r.get(5)?,
                    is_suspended: r.get(6)?,
                    page_number: r.get(7)?,
                    highlight_color: r.get(8)?,
                    due_date: r.get(9)?,
                    front_markdown: r.get(10)?,
                })
            })
            .map_err(|err| AppError::from_sqlite("Error leyendo filas de flashcards", err))?;
        for row in rows {
            let card = row
                .map_err(|err| AppError::from_sqlite("Error iterando filas de flashcards", err))?;
            validate_flashcard_type(&card.card_type)?;
            if !matches!(
                card.state.as_str(),
                "new" | "learning" | "review" | "relearning"
            ) {
                return Err(AppError::validation(
                    "El respaldo contiene un estado inválido en flashcards.",
                ));
            }
            if !card.ease_factor.is_finite() || !(1.3..=3.5).contains(&card.ease_factor) {
                return Err(AppError::validation(
                    "El respaldo contiene un ease_factor inválido en flashcards.",
                ));
            }
            if !(0..=3650).contains(&card.interval_days)
                || card.repetitions < 0
                || card.lapses < 0
                || (card.is_suspended != 0 && card.is_suspended != 1)
            {
                return Err(AppError::validation(
                    "El respaldo contiene valores numéricos inválidos en flashcards.",
                ));
            }
            if card.page_number.is_some_and(|p| p < 1) {
                return Err(AppError::validation(
                    "El respaldo contiene un número de página inválido en flashcards.",
                ));
            }
            if let Some(ref color) = card.highlight_color {
                validate_highlight_color(color)?;
            }
            validate_iso_date_key(&card.due_date).map_err(|_| {
                AppError::validation(
                    "El respaldo contiene una fecha due_date inválida en flashcards.",
                )
            })?;
            if card.front_markdown.trim().is_empty() {
                return Err(AppError::validation(
                    "El respaldo contiene una flashcard sin contenido frontal.",
                ));
            }
        }
    }

    // study_sessions
    {
        let mut stmt = conn
            .prepare(
                "SELECT phase, planned_seconds, duration_seconds, completed, local_date, local_hour
                 FROM study_sessions",
            )
            .map_err(|err| AppError::from_sqlite("Error validando filas de study_sessions", err))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            })
            .map_err(|err| AppError::from_sqlite("Error leyendo filas de study_sessions", err))?;
        for row in rows {
            let (phase, planned_seconds, duration_seconds, completed, local_date, local_hour) = row
                .map_err(|err| {
                    AppError::from_sqlite("Error iterando filas de study_sessions", err)
                })?;
            validate_pomodoro_phase(&phase)?;
            if !(1..=86_400).contains(&planned_seconds)
                || !(1..=86_400).contains(&duration_seconds)
                || (completed != 0 && completed != 1)
                || !(0..=23).contains(&local_hour)
            {
                return Err(AppError::validation(
                    "El respaldo contiene valores inválidos en study_sessions.",
                ));
            }
            validate_iso_date_key(&local_date).map_err(|_| {
                AppError::validation("El respaldo contiene una fecha inválida en study_sessions.")
            })?;
        }
    }

    // bookmarks
    {
        let mut stmt = conn
            .prepare(
                "SELECT page_number, length(title), length(note),
                        CASE WHEN location_cfi IS NULL THEN 0 ELSE length(location_cfi) END
                 FROM bookmarks",
            )
            .map_err(|err| AppError::from_sqlite("Error validando filas de bookmarks", err))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .map_err(|err| AppError::from_sqlite("Error leyendo filas de bookmarks", err))?;
        for row in rows {
            let (page_number, title_len, note_len, cfi_len) =
                row.map_err(|err| AppError::from_sqlite("Error iterando filas de bookmarks", err))?;
            if page_number < 1 || title_len > 512 || note_len > 16_384 || cfi_len > 8_192 {
                return Err(AppError::validation(
                    "El respaldo contiene valores inválidos en bookmarks.",
                ));
            }
        }
    }

    // book_content_sections
    {
        let mut stmt = conn
            .prepare(
                "SELECT page_number, length(trim(content)),
                        CASE WHEN content_zstd IS NULL THEN 0 ELSE length(content_zstd) END
                 FROM book_content_sections",
            )
            .map_err(|err| {
                AppError::from_sqlite("Error validando filas de book_content_sections", err)
            })?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })
            .map_err(|err| {
                AppError::from_sqlite("Error leyendo filas de book_content_sections", err)
            })?;
        for row in rows {
            let (page_number, content_len, zstd_len) = row.map_err(|err| {
                AppError::from_sqlite("Error iterando filas de book_content_sections", err)
            })?;
            if page_number < 1 || (content_len == 0 && zstd_len == 0) {
                return Err(AppError::validation(
                    "El respaldo contiene secciones vacías o inválidas en book_content_sections.",
                ));
            }
        }
    }

    Ok(())
}

/// Verifies a staged restored database AFTER `configure_and_migrate_connection` has run:
/// 1. Exact `sqlite_master` comparison against a freshly migrated in-memory reference DB
///    (zero views, no rogue objects, no dropped/altered security triggers or indexes).
/// 2. `PRAGMA foreign_key_check`.
/// 3. FTS5 `integrity-check` on all FTS tables.
/// 4. Row-level validation of security-sensitive columns across all tables.
pub fn verify_restored_database_integrity(conn: &Connection) -> Result<(), AppError> {
    verify_restored_schema_matches_reference(conn)?;

    let has_fk_violation: bool = conn
        .prepare("PRAGMA foreign_key_check")
        .and_then(|mut stmt| stmt.exists([]))
        .map_err(|err| AppError::from_sqlite("Error verificando claves foráneas", err))?;
    if has_fk_violation {
        return Err(AppError::validation(
            "El respaldo contiene referencias de claves foráneas inválidas.",
        ));
    }

    for fts_check_sql in [
        "INSERT INTO items_fts(items_fts) VALUES('integrity-check')",
        "INSERT INTO highlights_fts(highlights_fts) VALUES('integrity-check')",
        "INSERT INTO notes_fts(notes_fts) VALUES('integrity-check')",
        "INSERT INTO flashcards_fts(flashcards_fts) VALUES('integrity-check')",
        "INSERT INTO bookmarks_fts(bookmarks_fts) VALUES('integrity-check')",
        "INSERT INTO book_content_fts(book_content_fts) VALUES('integrity-check')",
    ] {
        conn.execute(fts_check_sql, []).map_err(|err| {
            AppError::from_sqlite("El índice de búsqueda del respaldo está dañado", err)
        })?;
    }

    verify_restored_row_invariants(conn)
}

pub fn install_security_authorizer(conn: &mut Connection) -> Result<(), AppError> {
    conn.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
        AuthAction::Attach { .. } | AuthAction::Detach { .. } => Authorization::Deny,
        _ => Authorization::Allow,
    }))
    .map_err(|err| AppError::from_sqlite("Error configurando autorizador SQLite", err))
}

pub fn configure_readonly_connection(conn: &mut Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA query_only = ON;
         PRAGMA foreign_keys = ON;
         PRAGMA trusted_schema = OFF;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16384;
         PRAGMA mmap_size = 268435456;",
    )
    .map_err(|err| AppError::from_sqlite("Error configurando lector SQLite", err))?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .map_err(|err| AppError::from_sqlite("Error activando modo defensivo SQLite", err))?;
    conn.set_prepared_statement_cache_capacity(READER_STMT_CACHE_CAPACITY);
    install_security_authorizer(conn)
}

/// Hardens a connection used to inspect external/untrusted backup databases read-only:
/// disables memory mapping (`mmap_size = 0` to prevent SIGBUS/SEH on truncated files),
/// enables defensive mode, disables triggers and views, and denies `ATTACH`/`DETACH`.
pub fn configure_untrusted_inspection_connection(conn: &mut Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA query_only = ON;
         PRAGMA foreign_keys = ON;
         PRAGMA trusted_schema = OFF;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16384;
         PRAGMA mmap_size = 0;",
    )
    .map_err(|err| {
        AppError::from_sqlite("Error configurando conexión de inspección SQLite", err)
    })?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .map_err(|err| AppError::from_sqlite("Error activando modo defensivo SQLite", err))?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, false)
        .map_err(|err| AppError::from_sqlite("Error deshabilitando triggers en inspección", err))?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_VIEW, false)
        .map_err(|err| AppError::from_sqlite("Error deshabilitando vistas en inspección", err))?;
    conn.set_prepared_statement_cache_capacity(READER_STMT_CACHE_CAPACITY);
    install_security_authorizer(conn)
}

pub fn configure_and_migrate_connection(conn: &mut Connection) -> Result<(), AppError> {
    // 1. Set busy_timeout FIRST so journal_mode = WAL and VACUUM never fail immediately under contention.
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA foreign_keys = ON;
         PRAGMA recursive_triggers = ON;
         PRAGMA secure_delete = ON;
         PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA trusted_schema = OFF;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16384;
         PRAGMA mmap_size = 268435456;
         PRAGMA wal_autocheckpoint = 4000;
         PRAGMA journal_size_limit = 67108864;",
    )
    .map_err(|err| AppError::from_sqlite("Error configurando PRAGMAs de SQLite", err))?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .map_err(|err| AppError::from_sqlite("Error activando modo defensivo SQLite", err))?;

    // 2. Enable incremental auto-vacuum ONCE BEFORE installing the security authorizer
    //    because VACUUM internally uses ATTACH/DETACH.
    let auto_vacuum_mode: i64 = conn
        .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))
        .map_err(|err| AppError::from_sqlite("Error consultando auto_vacuum", err))?;
    if auto_vacuum_mode != 2 {
        conn.execute_batch("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;")
            .map_err(|err| AppError::from_sqlite("Error activando auto_vacuum incremental", err))?;
    }

    // 3. Apply and verify schema migrations inside IMMEDIATE transactions.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS _sqlx_migrations (
            version BIGINT PRIMARY KEY,
            description TEXT NOT NULL,
            installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            success BOOLEAN NOT NULL,
            checksum BLOB NOT NULL,
            execution_time BIGINT NOT NULL
        );",
    )
    .map_err(|err| AppError::from_sqlite("Error inicializando tabla de migraciones", err))?;

    let existing_migrations: HashMap<i64, Vec<u8>> = {
        let mut stmt = conn
            .prepare(
                "SELECT version, checksum FROM _sqlx_migrations WHERE success = 1 ORDER BY version",
            )
            .map_err(|err| AppError::from_sqlite("Error verificando migraciones", err))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
            })
            .map_err(|err| AppError::from_sqlite("Error leyendo migraciones", err))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error iterando migraciones", err))?;
        rows.into_iter().collect()
    };

    let latest = latest_schema_version();
    if let Some(&max_applied) = existing_migrations.keys().max() {
        if max_applied > latest {
            return Err(AppError::validation(format!(
                "La base de datos requiere una versión más reciente de Librory (esquema v{max_applied})."
            )));
        }
    }

    let mut applied_v10 = false;

    for spec in migration_specs() {
        let canonical_checksum = sha256_lf_normalized(spec.sql);
        if let Some(stored_checksum) = existing_migrations.get(&spec.version) {
            if !matches_known_migration_checksum(stored_checksum, spec.sql, &canonical_checksum) {
                return Err(AppError::database(format!(
                    "Checksum incompatible para migración {}.",
                    spec.version
                )));
            }
            continue;
        }

        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| {
                AppError::from_sqlite("Error iniciando transacción de migración", err)
            })?;
        tx.execute_batch(spec.sql)
            .map_err(|err| AppError::from_sqlite("Error aplicando migración", err))?;
        if spec.version == 16 {
            backfill_note_links(&tx)?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO _sqlx_migrations (version, description, success, checksum, execution_time)
             VALUES (?1, ?2, 1, ?3, 0)",
            params![spec.version, spec.description, canonical_checksum],
        )
        .map_err(|err| AppError::from_sqlite("Error registrando migración", err))?;
        tx.commit()
            .map_err(|err| AppError::from_sqlite("Error confirmando migración", err))?;
        if spec.version == 10 {
            applied_v10 = true;
        }
    }

    // 4. Install SQLite authorizer blocking ATTACH / DETACH and tune prepared statement LRU.
    install_security_authorizer(conn)?;
    conn.set_prepared_statement_cache_capacity(WRITER_STMT_CACHE_CAPACITY);

    // 5. Compress legacy uncompressed book_content_sections rows ONLY when migration 10 was just
    //    applied during this open (avoiding O(DB size) full scans on routine cold starts).
    if applied_v10 {
        compress_legacy_book_content_sections(conn)?;
    }

    conn.execute_batch("PRAGMA optimize = 0x10002;")
        .map_err(|err| AppError::from_sqlite("Error optimizando estadísticas SQLite", err))?;

    Ok(())
}

fn backfill_note_links(tx: &Transaction<'_>) -> Result<(), AppError> {
    let notes_with_links: Vec<(String, String)> = {
        let mut stmt_sel = tx
            .prepare("SELECT id, content FROM notes WHERE instr(content, '[[') > 0")
            .map_err(|err| {
                AppError::from_sqlite("Error preparando backfill de enlaces de notas", err)
            })?;
        let rows = stmt_sel
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|err| {
                AppError::from_sqlite("Error consultando notas para backfill de enlaces", err)
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo nota para enlaces", err))?;
        rows
    };

    if notes_with_links.is_empty() {
        return Ok(());
    }

    let mut stmt_ins = tx
        .prepare(
            "INSERT OR IGNORE INTO note_links (source_id, target_title_norm)
             VALUES (?1, ?2)",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando inserción de enlaces", err))?;
    for (source_id, content) in notes_with_links {
        for target in crate::db::repos::extract_wikilink_targets(&content) {
            stmt_ins
                .execute(params![&source_id, target])
                .map_err(|err| AppError::from_sqlite("Error insertando enlace de nota", err))?;
        }
    }
    Ok(())
}

fn compress_legacy_book_content_sections(conn: &mut Connection) -> Result<(), AppError> {
    let mut compressor = crate::db::repos::book_content::new_section_compressor()?;
    let mut any_compressed = false;
    loop {
        let batch: Vec<(i64, String)> = {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT id, content
                     FROM book_content_sections
                     WHERE content_zstd IS NULL AND length(content) > 0
                     LIMIT 100",
                )
                .map_err(|err| {
                    AppError::from_sqlite("Error consultando secciones sin comprimir", err)
                })?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
                .map_err(|err| AppError::from_sqlite("Error leyendo secciones sin comprimir", err))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| {
                    AppError::from_sqlite("Error iterando secciones sin comprimir", err)
                })?;
            rows
        };

        if batch.is_empty() {
            break;
        }
        any_compressed = true;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| {
                AppError::from_sqlite("Error iniciando transacción de compresión", err)
            })?;
        {
            let mut stmt_upd = tx
                .prepare_cached(
                    "UPDATE book_content_sections
                     SET content = '', content_zstd = ?1
                     WHERE id = ?2",
                )
                .map_err(|err| AppError::from_sqlite("Error preparando compresión", err))?;
            for (row_id, content) in batch {
                let compressed = crate::db::repos::book_content::compress_section_text_with(
                    &mut compressor,
                    &content,
                )?;
                stmt_upd
                    .execute(params![compressed, row_id])
                    .map_err(|err| AppError::from_sqlite("Error comprimiendo sección", err))?;
            }
        }
        tx.commit()
            .map_err(|err| AppError::from_sqlite("Error confirmando compresión", err))?;
    }

    if any_compressed {
        let _ = conn.execute_batch("PRAGMA incremental_vacuum(64);");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_defensive_mode_secure_delete_and_untrusted_inspection_hardening() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure_and_migrate_connection(&mut conn).unwrap();

        let secure_delete: i64 = conn
            .query_row("PRAGMA secure_delete", [], |r| r.get(0))
            .unwrap();
        assert_eq!(secure_delete, 1);

        let defensive_on = conn.db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE).unwrap();
        assert!(defensive_on);

        verify_restored_database_integrity(&conn).unwrap();

        let tmp_db =
            std::env::temp_dir().join(format!("librory_mig_inspect_{}.db", uuid::Uuid::new_v4()));
        let mut inspect_conn = Connection::open(&tmp_db).unwrap();
        configure_untrusted_inspection_connection(&mut inspect_conn).unwrap();
        let mmap_size: i64 = inspect_conn
            .query_row("PRAGMA mmap_size", [], |r| r.get(0))
            .unwrap();
        let query_only: i64 = inspect_conn
            .query_row("PRAGMA query_only", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mmap_size, 0);
        assert_eq!(query_only, 1);
        assert!(inspect_conn
            .db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE)
            .unwrap());
        assert!(!inspect_conn
            .db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER)
            .unwrap());
        assert!(!inspect_conn
            .db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_VIEW)
            .unwrap());
        assert!(inspect_conn
            .execute("ATTACH DATABASE ':memory:' AS evil", [])
            .is_err());
        drop(inspect_conn);
        let _ = std::fs::remove_file(&tmp_db);
    }

    #[test]
    fn rejects_non_contiguous_migration_history_and_normalizes_sql() {
        assert_eq!(
            normalize_sql_definition(
                "CREATE TRIGGER t -- comment\r\nBEGIN\n  SELECT 'a  --  b''c';\nEND;"
            ),
            "CREATE TRIGGER t BEGIN SELECT 'a  --  b''c'; END"
        );

        let mut conn = Connection::open_in_memory().unwrap();
        configure_and_migrate_connection(&mut conn).unwrap();
        assert_eq!(
            verify_migration_compatibility(&conn).unwrap(),
            latest_schema_version()
        );

        // Gap in versions ([1, 3..=16]) must fail
        conn.execute("DELETE FROM _sqlx_migrations WHERE version = 2", [])
            .unwrap();
        assert!(verify_migration_compatibility(&conn).is_err());

        // Newer schema version than binary supports must be rejected on startup too
        let mut future_conn = Connection::open_in_memory().unwrap();
        configure_and_migrate_connection(&mut future_conn).unwrap();
        future_conn
            .execute(
                "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
                 VALUES (99, 'future_migration', 1, X'00', 0)",
                [],
            )
            .unwrap();
        assert!(configure_and_migrate_connection(&mut future_conn).is_err());
    }
}
