use crate::srs::{
    add_days_to_iso_date, compute_review_streak, compute_sm2_review, SrsCardState,
    DEFAULT_EASE_FACTOR,
};
use crate::storage::restrict_file_permissions;
use crate::validation::{
    clamp_limit, sanitize_fts_query, sanitize_note_folder, validate_cover_relative_path,
    validate_hex_color, validate_iso_date_key, validate_item_file_path, validate_item_id,
};
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::{
    params, params_from_iter, types::Value, Connection, OptionalExtension, TransactionBehavior,
};
use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

const INITIAL_SCHEMA_SQL: &str = include_str!("../migrations/001_initial_schema.sql");
const ADD_FAVORITES_SQL: &str = include_str!("../migrations/002_add_favorites.sql");
const ADD_STUDY_SESSIONS_SQL: &str = include_str!("../migrations/003_add_study_sessions.sql");
const ADD_NOTES_SQL: &str = include_str!("../migrations/004_add_notes.sql");
const SECURITY_HARDENING_SQL: &str = include_str!("../migrations/005_security_hardening.sql");
const PERFORMANCE_INDEXES_AND_FTS_SQL: &str =
    include_str!("../migrations/006_performance_indexes_and_fts.sql");
const ADD_FLASHCARDS_SQL: &str = include_str!("../migrations/007_add_flashcards.sql");
const ADD_BOOK_CONTENT_FTS_SQL: &str = include_str!("../migrations/008_add_book_content_fts.sql");

const EXPECTED_TABLES: &[&str] = &[
    "items",
    "shelves",
    "item_shelves",
    "tags",
    "item_tags",
    "highlights",
    "study_sessions",
    "notes",
    "flashcards",
    "flashcard_reviews",
    "book_content_sections",
    "book_index_status",
    "items_fts",
    "highlights_fts",
    "notes_fts",
    "flashcards_fts",
    "book_content_fts",
];

const MAX_TITLE_LEN: usize = 512;
const MAX_AUTHOR_LEN: usize = 256;
const MAX_TEXT_FIELD_LEN: usize = 2 * 1024 * 1024; // 2 MiB for long markdown notes/quotes
const MAX_BULK_IDS: usize = 10_000;
const PREPARED_STMT_CACHE_CAPACITY: usize = 96;
const MAX_BOOK_CONTENT_SECTIONS: usize = 2_500;
const MAX_BOOK_CONTENT_SECTION_CHARS: usize = 65_536;
const MAX_BOOK_CONTENT_TOTAL_BYTES: usize = 24 * 1024 * 1024;

// Explicit column projections aligned 1:1 with integer indices in row mappers (0..N).
const ITEMS_COLUMNS: &str = "id, title, author, type, status, file_path, cover_path, \
    file_format, file_hash, file_size, page_count, current_page, is_favorite, notes, \
    last_opened_at, created_at, updated_at";

const ITEMS_COLUMNS_ALIASED: &str = "i.id, i.title, i.author, i.type, i.status, i.file_path, \
    i.cover_path, i.file_format, i.file_hash, i.file_size, i.page_count, i.current_page, \
    i.is_favorite, i.notes, i.last_opened_at, i.created_at, i.updated_at";

const SHELF_COLUMNS: &str = "id, name, parent_id, category, sort_order, created_at, updated_at";

const TAG_COLUMNS: &str = "id, name, color, created_at";

const HIGHLIGHT_COLUMNS: &str = "id, item_id, quote_text, note_markdown, page_number, \
    location_cfi, color, created_at, updated_at";

const HIGHLIGHT_WITH_ITEM_COLUMNS: &str = "h.id, h.item_id, h.quote_text, h.note_markdown, \
    h.page_number, h.location_cfi, h.color, h.created_at, h.updated_at, \
    i.title, i.author, i.type, i.file_format, i.file_path";

const NOTE_COLUMNS: &str = "id, title, content, folder, tags_json, item_id, is_pinned, \
    created_at, updated_at";

const NOTE_WITH_ITEM_COLUMNS: &str = "n.id, n.title, n.content, n.folder, n.tags_json, \
    n.item_id, n.is_pinned, n.created_at, n.updated_at, i.title, i.author";

const STUDY_SESSION_COLUMNS: &str = "id, item_id, phase, planned_seconds, duration_seconds, \
    completed, started_at, ended_at, local_date, local_hour, created_at";

const STUDY_SESSION_WITH_ITEM_COLUMNS: &str = "s.id, s.item_id, s.phase, s.planned_seconds, \
    s.duration_seconds, s.completed, s.started_at, s.ended_at, s.local_date, s.local_hour, \
    s.created_at, i.title, i.author";

const FLASHCARD_WITH_ITEM_COLUMNS: &str = "f.id, f.highlight_id, f.item_id, f.card_type, \
    f.front_markdown, f.back_markdown, f.source_quote, f.page_number, f.highlight_color, \
    f.state, f.due_date, f.interval_days, f.ease_factor, f.repetitions, f.lapses, \
    f.is_suspended, f.last_reviewed_at, f.created_at, f.updated_at, \
    i.title, i.author, i.file_format, i.file_path";

#[derive(Clone)]
pub struct DbState {
    conn: Arc<Mutex<Connection>>,
}

impl DbState {
    pub(crate) fn conn_arc(&self) -> Arc<Mutex<Connection>> {
        Arc::clone(&self.conn)
    }

    async fn with_conn<T, F>(&self, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
    {
        let conn_arc = Arc::clone(&self.conn);
        tauri::async_runtime::spawn_blocking(move || {
            let mut conn = conn_arc
                .lock()
                .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;
            f(&mut conn)
        })
        .await
        .map_err(|_| "Error interno ejecutando operación de base de datos.".to_string())?
    }
}

pub(crate) fn has_file_hash_arc(
    conn_arc: &Arc<Mutex<Connection>>,
    file_hash: &str,
) -> Result<bool, String> {
    let conn = conn_arc
        .lock()
        .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;
    let mut stmt = conn
        .prepare_cached("SELECT 1 FROM items WHERE file_hash = ?1 LIMIT 1")
        .map_err(|err| format!("Error verificando duplicado en base de datos: {err}"))?;
    let found = stmt
        .query_row(params![file_hash], |_| Ok(()))
        .optional()
        .map_err(|err| format!("Error consultando duplicado en base de datos: {err}"))?;
    Ok(found.is_some())
}

struct MigrationSpec {
    version: i64,
    description: &'static str,
    sql: &'static str,
}

fn migration_specs() -> Vec<MigrationSpec> {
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
    ]
}

fn configure_and_migrate_connection(conn: &mut Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA recursive_triggers = ON;
         PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA trusted_schema = OFF;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16000;",
    )
    .map_err(|err| format!("Error configurando PRAGMAs de SQLite: {err}"))?;

    conn.set_prepared_statement_cache_capacity(PREPARED_STMT_CACHE_CAPACITY);

    // Explicitly block ATTACH / DETACH database operations at the SQLite authorizer level.
    conn.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
        AuthAction::Attach { .. } | AuthAction::Detach { .. } => Authorization::Deny,
        _ => Authorization::Allow,
    }))
    .map_err(|err| format!("Error configurando autorizador SQLite: {err}"))?;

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
    .map_err(|err| format!("Error inicializando tabla de migraciones: {err}"))?;

    for spec in migration_specs() {
        let already_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM _sqlx_migrations WHERE version = ?1 AND success = 1)",
                params![spec.version],
                |row| row.get::<_, i64>(0),
            )
            .map(|v| v != 0)
            .map_err(|err| format!("Error verificando migración {}: {err}", spec.version))?;

        if already_applied {
            continue;
        }

        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| {
                format!(
                    "Error iniciando transacción de migración {}: {err}",
                    spec.version
                )
            })?;
        tx.execute_batch(spec.sql)
            .map_err(|err| format!("Error aplicando migración {}: {err}", spec.version))?;

        let mut hasher = Sha256::new();
        hasher.update(spec.sql.as_bytes());
        let checksum = hasher.finalize().to_vec();

        tx.execute(
            "INSERT OR REPLACE INTO _sqlx_migrations (version, description, success, checksum, execution_time)
             VALUES (?1, ?2, 1, ?3, 0)",
            params![spec.version, spec.description, checksum],
        )
        .map_err(|err| format!("Error registrando migración {}: {err}", spec.version))?;
        tx.commit()
            .map_err(|err| format!("Error confirmando migración {}: {err}", spec.version))?;
    }

    conn.execute_batch("PRAGMA optimize = 0x10002;")
        .map_err(|err| format!("Error optimizando estadísticas de SQLite: {err}"))?;

    Ok(())
}

pub fn init_db(app: &tauri::AppHandle) -> Result<DbState, Box<dyn std::error::Error>> {
    let config_dir = app.path().app_config_dir()?;
    std::fs::create_dir_all(&config_dir)?;
    let db_path = config_dir.join("library.db");
    let mut conn = Connection::open(&db_path)?;
    restrict_file_permissions(&db_path);
    configure_and_migrate_connection(&mut conn)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::Other, err))?;
    Ok(DbState {
        conn: Arc::new(Mutex::new(conn)),
    })
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

/// Formats the current UTC timestamp as `YYYY-MM-DDTHH:MM:SS.mmmZ` in Rust without a SQLite round-trip.
fn utc_now_iso() -> String {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_unix_millis_iso(duration.as_secs(), duration.subsec_millis())
}

fn format_unix_millis_iso(total_secs: u64, millis: u32) -> String {
    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (exact for all proleptic Gregorian dates).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let day = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let month = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if month <= 2 { y + 1 } else { y };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn validate_item_type(v: &str) -> Result<&str, String> {
    match v {
        "book" | "summary" | "article" | "paper" | "course" | "unsorted" => Ok(v),
        _ => Err("Tipo de recurso inválido.".to_string()),
    }
}

fn validate_item_status(v: &str) -> Result<&str, String> {
    match v {
        "inbox" | "to_read" | "reading" | "reference" | "finished" => Ok(v),
        _ => Err("Estado de recurso inválido.".to_string()),
    }
}

fn validate_file_format(v: &str) -> Result<&str, String> {
    match v {
        "pdf" | "epub" => Ok(v),
        _ => Err("Formato de archivo inválido.".to_string()),
    }
}

fn validate_shelf_category(v: &str) -> Result<&str, String> {
    match v {
        "project" | "area" | "author" | "custom" => Ok(v),
        _ => Err("Categoría de estantería inválida.".to_string()),
    }
}

fn validate_highlight_color(v: &str) -> Result<&str, String> {
    match v {
        "amber" | "sage" | "clay" | "slate" => Ok(v),
        _ => Err("Color de subrayado inválido.".to_string()),
    }
}

fn validate_pomodoro_phase(v: &str) -> Result<&str, String> {
    match v {
        "focus" | "short_break" | "long_break" => Ok(v),
        _ => Err("Fase Pomodoro inválida.".to_string()),
    }
}

fn validate_flashcard_type(v: &str) -> Result<&str, String> {
    match v {
        "qa" | "cloze" | "recall" => Ok(v),
        _ => Err("Tipo de flashcard inválido.".to_string()),
    }
}

fn validate_book_index_status(v: &str) -> Result<&str, String> {
    match v {
        "pending" | "indexed" | "empty" | "error" => Ok(v),
        _ => Err("Estado de indexación inválido.".to_string()),
    }
}

fn clean_book_content_text(raw: &str, max_chars: usize) -> String {
    if raw.len() <= max_chars
        && !raw.as_bytes().contains(&0)
        && !raw.contains('\u{E000}')
        && !raw.contains('\u{E001}')
    {
        return raw.to_string();
    }
    raw.chars()
        .filter(|ch| *ch != '\0' && *ch != '\u{E000}' && *ch != '\u{E001}')
        .take(max_chars)
        .collect()
}

fn clean_bounded_text(raw: &str, max_chars: usize) -> String {
    if raw.len() <= max_chars && !raw.as_bytes().contains(&0) {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len().min(max_chars));
    for ch in raw.chars().filter(|ch| *ch != '\0').take(max_chars) {
        out.push(ch);
    }
    out
}

fn normalize_note_tags(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in tags.iter().take(64) {
        let trimmed = raw
            .trim()
            .trim_start_matches('#')
            .chars()
            .filter(|ch| !ch.is_control())
            .collect::<String>();
        let collapsed = trimmed.split_whitespace().collect::<Vec<_>>().join("-");
        let limited: String = collapsed.chars().take(64).collect();
        if limited.is_empty() {
            continue;
        }
        let key = limited.to_lowercase();
        if seen.insert(key) {
            out.push(limited);
        }
    }
    out
}

fn parse_tags_json(raw: &str) -> Vec<String> {
    if raw == "[]" || raw.is_empty() {
        return Vec::new();
    }
    serde_json::from_str::<Vec<String>>(raw)
        .map(|tags| normalize_note_tags(&tags))
        .unwrap_or_default()
}

fn dedup_bulk_ids(ids: Vec<String>) -> Result<Vec<String>, String> {
    if ids.len() > MAX_BULK_IDS {
        return Err("Demasiados elementos en operación en lote.".to_string());
    }
    let mut seen = HashSet::with_capacity(ids.len());
    let mut unique = Vec::with_capacity(ids.len());
    for id in ids {
        if seen.insert(id.clone()) {
            unique.push(id);
        }
    }
    Ok(unique)
}

// ============================================================================
// Domain DTOs (field names match src/types/domain.ts 1:1)
// ============================================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseHealthReport {
    pub connected: bool,
    pub journal_mode: String,
    pub foreign_keys_enabled: bool,
    pub recursive_triggers_enabled: bool,
    pub tables: Vec<String>,
    pub missing_tables: Vec<String>,
    pub applied_migrations: Vec<i64>,
    pub items_count: i64,
    pub fts_indexed_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FtsSmokeTestResult {
    pub ok: bool,
    pub matched_title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryItem {
    pub id: String,
    pub title: String,
    pub author: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub status: String,
    pub file_path: String,
    pub cover_path: Option<String>,
    pub file_format: String,
    pub file_hash: Option<String>,
    pub file_size: i64,
    pub page_count: i64,
    pub current_page: i64,
    pub is_favorite: i64,
    pub notes: String,
    pub last_opened_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryItemWithRelations {
    #[serde(flatten)]
    pub item: LibraryItem,
    pub shelf_ids: Vec<String>,
    pub tag_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ItemFilter {
    pub status: Option<String>,
    #[serde(rename = "type")]
    pub item_type: Option<String>,
    pub shelf_id: Option<String>,
    pub shelf_ids: Option<Vec<String>>,
    pub tag_id: Option<String>,
    pub favorite_only: Option<bool>,
    pub recent_only: Option<bool>,
    pub sort_by: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateItemInput {
    pub id: Option<String>,
    pub title: String,
    pub author: Option<String>,
    #[serde(rename = "type")]
    pub item_type: Option<String>,
    pub status: Option<String>,
    pub file_path: String,
    pub cover_path: Option<String>,
    pub file_format: String,
    pub file_hash: Option<String>,
    pub file_size: Option<i64>,
    pub page_count: Option<i64>,
    pub current_page: Option<i64>,
    pub is_favorite: Option<i64>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct UpdateItemInput {
    pub title: Option<String>,
    pub author: Option<String>,
    #[serde(rename = "type")]
    pub item_type: Option<String>,
    pub status: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub cover_path: Option<Option<String>>,
    pub page_count: Option<i64>,
    pub current_page: Option<i64>,
    pub is_favorite: Option<i64>,
    pub notes: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub last_opened_at: Option<Option<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveReadingProgressInput {
    pub item_id: String,
    pub current_page: f64,
    pub page_count: Option<f64>,
    pub mark_finished: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ItemFilePathsRow {
    pub id: String,
    pub file_path: String,
    pub cover_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FtsSearchResult {
    pub item: LibraryItem,
    pub rank: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct NavigationCounts {
    pub inbox: i64,
    pub all: i64,
    pub favorites: i64,
    pub recent: i64,
    pub highlights: i64,
    pub notes: i64,
    pub due_flashcards: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Shelf {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub category: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShelfWithCount {
    #[serde(flatten)]
    pub shelf: Shelf,
    pub direct_item_count: i64,
    pub item_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateShelfInput {
    pub name: String,
    pub parent_id: Option<String>,
    pub category: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct UpdateShelfInput {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub parent_id: Option<Option<String>>,
    pub category: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TagWithCount {
    #[serde(flatten)]
    pub tag: Tag,
    pub item_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateTagInput {
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct UpdateTagInput {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub color: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Highlight {
    pub id: String,
    pub item_id: String,
    pub quote_text: String,
    pub note_markdown: String,
    pub page_number: Option<i64>,
    pub location_cfi: Option<String>,
    pub color: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HighlightWithItem {
    #[serde(flatten)]
    pub highlight: Highlight,
    pub item_title: String,
    pub item_author: String,
    pub item_type: String,
    pub item_file_format: String,
    pub item_file_path: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateHighlightInput {
    pub item_id: String,
    pub quote_text: String,
    pub note_markdown: Option<String>,
    pub page_number: Option<i64>,
    pub location_cfi: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct UpdateHighlightInput {
    pub quote_text: Option<String>,
    pub note_markdown: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub page_number: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub location_cfi: Option<Option<String>>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NoteWithItem {
    pub id: String,
    pub title: String,
    pub content: String,
    pub folder: String,
    pub tags_json: String,
    pub item_id: Option<String>,
    pub is_pinned: i64,
    pub created_at: String,
    pub updated_at: String,
    pub tags: Vec<String>,
    pub item_title: Option<String>,
    pub item_author: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateNoteInput {
    pub title: String,
    pub content: Option<String>,
    pub folder: Option<String>,
    pub tags: Option<Vec<String>>,
    pub item_id: Option<String>,
    pub is_pinned: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct UpdateNoteInput {
    pub title: Option<String>,
    pub content: Option<String>,
    pub folder: Option<String>,
    pub tags: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub item_id: Option<Option<String>>,
    pub is_pinned: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StudySession {
    pub id: String,
    pub item_id: Option<String>,
    pub phase: String,
    pub planned_seconds: i64,
    pub duration_seconds: i64,
    pub completed: i64,
    pub started_at: String,
    pub ended_at: String,
    pub local_date: String,
    pub local_hour: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct StudySessionWithItem {
    #[serde(flatten)]
    pub session: StudySession,
    pub item_title: Option<String>,
    pub item_author: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateStudySessionInput {
    pub item_id: Option<String>,
    pub phase: String,
    pub planned_seconds: f64,
    pub duration_seconds: f64,
    pub completed: bool,
    pub started_at: String,
    pub ended_at: String,
    pub local_date: String,
    pub local_hour: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PomodoroBookOption {
    pub id: String,
    pub title: String,
    pub author: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfProgressRow {
    pub id: String,
    pub name: String,
    pub total_count: i64,
    pub finished_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReadingStatsRawPayload {
    pub items: Vec<LibraryItem>,
    pub top_shelves: Vec<ShelfProgressRow>,
    pub highlight_count: i64,
    pub highlight_created_at: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActivityItemRow {
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActivityStatsRawPayload {
    pub items: Vec<ActivityItemRow>,
    pub highlight_created_at: Vec<String>,
    pub note_created_at: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Flashcard {
    pub id: String,
    pub highlight_id: Option<String>,
    pub item_id: Option<String>,
    pub card_type: String,
    pub front_markdown: String,
    pub back_markdown: String,
    pub source_quote: String,
    pub page_number: Option<i64>,
    pub highlight_color: Option<String>,
    pub state: String,
    pub due_date: String,
    pub interval_days: i64,
    pub ease_factor: f64,
    pub repetitions: i64,
    pub lapses: i64,
    pub is_suspended: i64,
    pub last_reviewed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FlashcardWithItem {
    #[serde(flatten)]
    pub card: Flashcard,
    pub item_title: Option<String>,
    pub item_author: Option<String>,
    pub item_file_format: Option<String>,
    pub item_file_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateFlashcardInput {
    pub highlight_id: Option<String>,
    pub item_id: Option<String>,
    pub card_type: Option<String>,
    pub front_markdown: String,
    pub back_markdown: Option<String>,
    pub source_quote: Option<String>,
    pub page_number: Option<i64>,
    pub highlight_color: Option<String>,
    pub due_date: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BulkCreateFlashcardsInput {
    pub highlight_ids: Vec<String>,
    pub card_type: Option<String>,
    pub due_date: String,
    pub skip_existing: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct UpdateFlashcardInput {
    pub card_type: Option<String>,
    pub front_markdown: Option<String>,
    pub back_markdown: Option<String>,
    pub source_quote: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub page_number: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub highlight_color: Option<Option<String>>,
    pub is_suspended: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ReviewFlashcardInput {
    pub id: String,
    pub rating: i64,
    pub local_date: String,
    pub review_duration_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFlashcardResult {
    pub card: FlashcardWithItem,
    pub review_id: String,
    pub next_interval_days: i64,
    pub next_due_date: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardStatsSummary {
    pub total_cards: i64,
    pub due_today: i64,
    pub new_cards: i64,
    pub learning_cards: i64,
    pub mature_cards: i64,
    pub suspended_cards: i64,
    pub reviewed_today: i64,
    pub retention_rate_30d: f64,
    pub review_streak_days: i64,
    pub due_tomorrow: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BookContentSectionInput {
    pub page_number: i64,
    pub section_title: Option<String>,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ReplaceBookContentInput {
    pub item_id: String,
    pub sections: Vec<BookContentSectionInput>,
    pub status: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BookIndexStatus {
    pub item_id: String,
    pub status: String,
    pub section_count: i64,
    pub word_count: i64,
    pub error_message: String,
    pub indexed_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookIndexSummary {
    pub total_local_books: i64,
    pub indexed_books: i64,
    pub empty_books: i64,
    pub error_books: i64,
    pub pending_books: i64,
    pub indexed_sample_books: i64,
    pub total_sections: i64,
    pub total_words: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct UnindexedBookCandidate {
    pub id: String,
    pub title: String,
    pub file_path: String,
    pub file_format: String,
    pub file_size: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BookContentSearchHit {
    pub section_id: i64,
    pub item_id: String,
    pub item_title: String,
    pub item_author: String,
    pub item_type: String,
    pub item_file_format: String,
    pub item_file_path: String,
    pub item_cover_path: Option<String>,
    pub page_number: i64,
    pub section_title: String,
    pub snippet: String,
    pub rank: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookContentSearchResponse {
    pub hits: Vec<BookContentSearchHit>,
    pub total_hits: i64,
    pub matched_books: i64,
}

// ============================================================================
// Row Mappers (positional integer indexing aligned with explicit SELECT lists)
// ============================================================================

fn map_library_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<LibraryItem> {
    Ok(LibraryItem {
        id: row.get(0)?,
        title: row.get(1)?,
        author: row.get(2)?,
        item_type: row.get(3)?,
        status: row.get(4)?,
        file_path: row.get(5)?,
        cover_path: row.get(6)?,
        file_format: row.get(7)?,
        file_hash: row.get(8)?,
        file_size: row.get(9)?,
        page_count: row.get(10)?,
        current_page: row.get(11)?,
        is_favorite: row.get(12)?,
        notes: row.get(13)?,
        last_opened_at: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

fn map_shelf(row: &rusqlite::Row<'_>) -> rusqlite::Result<Shelf> {
    Ok(Shelf {
        id: row.get(0)?,
        name: row.get(1)?,
        parent_id: row.get(2)?,
        category: row.get(3)?,
        sort_order: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn map_tag(row: &rusqlite::Row<'_>) -> rusqlite::Result<Tag> {
    Ok(Tag {
        id: row.get(0)?,
        name: row.get(1)?,
        color: row.get(2)?,
        created_at: row.get(3)?,
    })
}

fn map_highlight(row: &rusqlite::Row<'_>) -> rusqlite::Result<Highlight> {
    Ok(Highlight {
        id: row.get(0)?,
        item_id: row.get(1)?,
        quote_text: row.get(2)?,
        note_markdown: row.get(3)?,
        page_number: row.get(4)?,
        location_cfi: row.get(5)?,
        color: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn map_highlight_with_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<HighlightWithItem> {
    Ok(HighlightWithItem {
        highlight: map_highlight(row)?,
        item_title: row.get(9)?,
        item_author: row.get(10)?,
        item_type: row.get(11)?,
        item_file_format: row.get(12)?,
        item_file_path: row.get(13)?,
    })
}

fn map_note_base(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteWithItem> {
    let tags_json: String = row.get(4)?;
    let tags = parse_tags_json(&tags_json);
    Ok(NoteWithItem {
        id: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        folder: row.get(3)?,
        tags_json,
        item_id: row.get(5)?,
        is_pinned: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        tags,
        item_title: None,
        item_author: None,
    })
}

fn map_note_with_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteWithItem> {
    let tags_json: String = row.get(4)?;
    let tags = parse_tags_json(&tags_json);
    Ok(NoteWithItem {
        id: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        folder: row.get(3)?,
        tags_json,
        item_id: row.get(5)?,
        is_pinned: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        tags,
        item_title: row.get(9)?,
        item_author: row.get(10)?,
    })
}

fn map_study_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<StudySession> {
    Ok(StudySession {
        id: row.get(0)?,
        item_id: row.get(1)?,
        phase: row.get(2)?,
        planned_seconds: row.get(3)?,
        duration_seconds: row.get(4)?,
        completed: row.get(5)?,
        started_at: row.get(6)?,
        ended_at: row.get(7)?,
        local_date: row.get(8)?,
        local_hour: row.get(9)?,
        created_at: row.get(10)?,
    })
}

fn attach_note_item_meta(conn: &Connection, note: &mut NoteWithItem) -> Result<(), String> {
    if let Some(ref item_id) = note.item_id {
        let mut stmt = conn
            .prepare_cached("SELECT title, author FROM items WHERE id = ?1 LIMIT 1")
            .map_err(|err| err.to_string())?;
        if let Some((title, author)) = stmt
            .query_row(params![item_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .optional()
            .map_err(|err| err.to_string())?
        {
            note.item_title = Some(title);
            note.item_author = Some(author);
        }
    }
    Ok(())
}

fn map_flashcard(row: &rusqlite::Row<'_>) -> rusqlite::Result<Flashcard> {
    Ok(Flashcard {
        id: row.get(0)?,
        highlight_id: row.get(1)?,
        item_id: row.get(2)?,
        card_type: row.get(3)?,
        front_markdown: row.get(4)?,
        back_markdown: row.get(5)?,
        source_quote: row.get(6)?,
        page_number: row.get(7)?,
        highlight_color: row.get(8)?,
        state: row.get(9)?,
        due_date: row.get(10)?,
        interval_days: row.get(11)?,
        ease_factor: row.get(12)?,
        repetitions: row.get(13)?,
        lapses: row.get(14)?,
        is_suspended: row.get(15)?,
        last_reviewed_at: row.get(16)?,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
    })
}

fn map_flashcard_with_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<FlashcardWithItem> {
    Ok(FlashcardWithItem {
        card: map_flashcard(row)?,
        item_title: row.get(19)?,
        item_author: row.get(20)?,
        item_file_format: row.get(21)?,
        item_file_path: row.get(22)?,
    })
}

fn get_flashcard_with_item_sync(
    conn: &Connection,
    id: &str,
) -> Result<Option<FlashcardWithItem>, String> {
    let sql = format!(
        "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
         FROM flashcards f
         LEFT JOIN items i ON i.id = f.item_id
         WHERE f.id = ?1
         LIMIT 1"
    );
    let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
    stmt.query_row(params![id], map_flashcard_with_item)
        .optional()
        .map_err(|err| err.to_string())
}

// ============================================================================
// Filter Helpers (EXISTS semi-joins — zero SELECT DISTINCT / zero 900-shelf cap)
// ============================================================================

fn resolve_order_clause(sort_by: Option<&str>, recent_only: bool) -> &'static str {
    if recent_only {
        return "ORDER BY i.last_opened_at DESC";
    }
    match sort_by {
        Some("title_asc") => "ORDER BY i.title COLLATE NOCASE ASC",
        Some("author_asc") => {
            "ORDER BY CASE WHEN i.author = '' THEN 1 ELSE 0 END, i.author COLLATE NOCASE ASC, i.title COLLATE NOCASE ASC"
        }
        _ => "ORDER BY i.created_at DESC",
    }
}

struct FilterSql {
    empty_result: bool,
    where_sql: String,
    params: Vec<Value>,
}

fn build_filter_sql(filter: &ItemFilter) -> Result<FilterSql, String> {
    let mut clauses = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(ref shelf_ids) = filter.shelf_ids {
        if shelf_ids.is_empty() {
            return Ok(FilterSql {
                empty_result: true,
                where_sql: String::new(),
                params: Vec::new(),
            });
        }
        if shelf_ids.len() > MAX_BULK_IDS {
            return Err("Demasiadas estanterías en el filtro.".to_string());
        }
        let mut seen = HashSet::with_capacity(shelf_ids.len());
        let unique: Vec<&str> = shelf_ids
            .iter()
            .filter(|id| !id.is_empty() && seen.insert(id.as_str()))
            .map(String::as_str)
            .collect();
        if unique.is_empty() {
            return Ok(FilterSql {
                empty_result: true,
                where_sql: String::new(),
                params: Vec::new(),
            });
        }
        if unique.len() == 1 {
            values.push(Value::Text(unique[0].to_string()));
            clauses.push(format!(
                "EXISTS (SELECT 1 FROM item_shelves ishf WHERE ishf.item_id = i.id AND ishf.shelf_id = ?{})",
                values.len()
            ));
        } else {
            let ids_json = serde_json::to_string(&unique)
                .map_err(|err| format!("Error serializando filtro de estanterías: {err}"))?;
            values.push(Value::Text(ids_json));
            clauses.push(format!(
                "EXISTS (SELECT 1 FROM item_shelves ishf WHERE ishf.item_id = i.id AND ishf.shelf_id IN (SELECT value FROM json_each(?{})))",
                values.len()
            ));
        }
    } else if let Some(ref shelf_id) = filter.shelf_id {
        if !shelf_id.is_empty() {
            values.push(Value::Text(shelf_id.clone()));
            clauses.push(format!(
                "EXISTS (SELECT 1 FROM item_shelves ishf WHERE ishf.item_id = i.id AND ishf.shelf_id = ?{})",
                values.len()
            ));
        }
    }

    if let Some(ref tag_id) = filter.tag_id {
        if !tag_id.is_empty() {
            values.push(Value::Text(tag_id.clone()));
            clauses.push(format!(
                "EXISTS (SELECT 1 FROM item_tags itag WHERE itag.item_id = i.id AND itag.tag_id = ?{})",
                values.len()
            ));
        }
    }

    if let Some(ref status) = filter.status {
        validate_item_status(status)?;
        values.push(Value::Text(status.clone()));
        clauses.push(format!("i.status = ?{}", values.len()));
    }

    if let Some(ref item_type) = filter.item_type {
        validate_item_type(item_type)?;
        values.push(Value::Text(item_type.clone()));
        clauses.push(format!("i.type = ?{}", values.len()));
    }

    if filter.favorite_only.unwrap_or(false) {
        clauses.push("i.is_favorite = 1".to_string());
    }

    if filter.recent_only.unwrap_or(false) {
        clauses.push("i.last_opened_at IS NOT NULL".to_string());
    }

    Ok(FilterSql {
        empty_result: false,
        where_sql: if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        },
        params: values,
    })
}

fn query_item_by_id_internal(conn: &Connection, id: &str) -> Result<Option<LibraryItem>, String> {
    let sql = format!("SELECT {ITEMS_COLUMNS} FROM items WHERE id = ?1 LIMIT 1");
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| format!("Error preparando consulta de libro: {err}"))?;
    stmt.query_row(params![id], map_library_item)
        .optional()
        .map_err(|err| format!("Error consultando libro: {err}"))
}

fn query_list_items_with_parts(
    conn: &Connection,
    mut parts: FilterSql,
    sort_by: Option<&str>,
    recent_only: bool,
    limit: Option<i64>,
) -> Result<Vec<LibraryItem>, String> {
    if parts.empty_result {
        return Ok(Vec::new());
    }

    let order_sql = resolve_order_clause(sort_by, recent_only);
    let mut limit_sql = String::new();
    if let Some(limit_val) = limit {
        if limit_val > 0 {
            let safe_limit = limit_val.min(10_000);
            parts.params.push(Value::Integer(safe_limit));
            limit_sql = format!("LIMIT ?{}", parts.params.len());
        }
    }

    let sql = format!(
        "SELECT {ITEMS_COLUMNS_ALIASED} FROM items i {} {} {}",
        parts.where_sql, order_sql, limit_sql
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| format!("Error preparando consulta de libros: {err}"))?;
    let rows = stmt
        .query_map(params_from_iter(parts.params.iter()), map_library_item)
        .map_err(|err| format!("Error ejecutando consulta de libros: {err}"))?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| format!("Error leyendo libro: {err}"))?);
    }
    Ok(out)
}

fn aggregate_shelf_counts(
    shelves: Vec<Shelf>,
    links: Vec<(String, String)>,
) -> Vec<ShelfWithCount> {
    let shelf_count = shelves.len();
    let mut shelf_idx_by_id: HashMap<&str, usize> = HashMap::with_capacity(shelf_count);
    for (idx, shelf) in shelves.iter().enumerate() {
        shelf_idx_by_id.insert(shelf.id.as_str(), idx);
    }

    let mut children: Vec<Vec<usize>> = vec![Vec::new(); shelf_count];
    for (idx, shelf) in shelves.iter().enumerate() {
        if let Some(ref pid) = shelf.parent_id {
            if let Some(&parent_idx) = shelf_idx_by_id.get(pid.as_str()) {
                children[parent_idx].push(idx);
            }
        }
    }

    let mut item_intern: HashMap<String, u32> = HashMap::new();
    let mut next_item_id: u32 = 0;
    let mut direct_items: Vec<Vec<u32>> = vec![Vec::new(); shelf_count];
    for (item_id, shelf_id) in links {
        if let Some(&s_idx) = shelf_idx_by_id.get(shelf_id.as_str()) {
            let interned = *item_intern.entry(item_id).or_insert_with(|| {
                let assigned = next_item_id;
                next_item_id = next_item_id.saturating_add(1);
                assigned
            });
            direct_items[s_idx].push(interned);
        }
    }

    // Drop string-keyed borrow maps before moving `shelves` into result structs.
    drop(shelf_idx_by_id);
    drop(item_intern);

    let mut visited_gen: Vec<u32> = vec![0; shelf_count];
    let mut current_gen: u32 = 0;
    let mut stack: Vec<usize> = Vec::new();
    let mut distinct_items: HashSet<u32> = HashSet::new();

    shelves
        .into_iter()
        .enumerate()
        .map(|(idx, shelf)| {
            let direct_count = direct_items[idx].len() as i64;
            let total_count = if children[idx].is_empty() {
                direct_count
            } else {
                current_gen = current_gen.wrapping_add(1);
                if current_gen == 0 {
                    visited_gen.fill(0);
                    current_gen = 1;
                }
                stack.clear();
                distinct_items.clear();
                stack.push(idx);
                visited_gen[idx] = current_gen;
                while let Some(node) = stack.pop() {
                    for &item_u32 in &direct_items[node] {
                        distinct_items.insert(item_u32);
                    }
                    for &child in &children[node] {
                        if visited_gen[child] != current_gen {
                            visited_gen[child] = current_gen;
                            stack.push(child);
                        }
                    }
                }
                distinct_items.len() as i64
            };
            ShelfWithCount {
                shelf,
                direct_item_count: direct_count,
                item_count: total_count,
            }
        })
        .collect()
}

// ============================================================================
// Health & Smoke Test Commands
// ============================================================================

#[tauri::command]
pub async fn db_check_health(
    state: tauri::State<'_, DbState>,
) -> Result<DatabaseHealthReport, String> {
    state
        .with_conn(|conn| {
            let tables: Vec<String> = {
                let mut table_stmt = conn
                    .prepare_cached(
                        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
                    )
                    .map_err(|err| format!("Error consultando tablas: {err}"))?;
                let rows = table_stmt
                    .query_map([], |r| r.get(0))
                    .map_err(|err| format!("Error listando tablas: {err}"))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| format!("Error leyendo tablas: {err}"))?
            };

            let fk: i64 = conn
                .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
                .map_err(|err| format!("Error consultando PRAGMA foreign_keys: {err}"))?;
            let rt: i64 = conn
                .query_row("PRAGMA recursive_triggers", [], |r| r.get(0))
                .map_err(|err| format!("Error consultando PRAGMA recursive_triggers: {err}"))?;
            let journal_mode: String = conn
                .query_row("PRAGMA journal_mode", [], |r| r.get(0))
                .map_err(|err| format!("Error consultando PRAGMA journal_mode: {err}"))?;

            let applied_migrations: Vec<i64> = {
                let mut mig_stmt = conn
                    .prepare_cached(
                        "SELECT version FROM _sqlx_migrations WHERE success = 1 ORDER BY version",
                    )
                    .map_err(|err| format!("Error consultando migraciones: {err}"))?;
                let rows = mig_stmt
                    .query_map([], |r| r.get(0))
                    .map_err(|err| format!("Error listando migraciones: {err}"))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| format!("Error leyendo migraciones: {err}"))?
            };

            let items_count: i64 = conn
                .prepare_cached("SELECT COUNT(*) FROM items")
                .map_err(|err| format!("Error preparando conteo de recursos: {err}"))?
                .query_row([], |r| r.get(0))
                .map_err(|err| format!("Error contando recursos: {err}"))?;

            let fts_indexed_count: i64 = conn
                .prepare_cached("SELECT COUNT(*) FROM items_fts_docsize")
                .map_err(|err| format!("Error preparando conteo FTS5: {err}"))?
                .query_row([], |r| r.get(0))
                .map_err(|err| format!("Error contando documentos FTS5: {err}"))?;

            let table_set: HashSet<&str> = tables.iter().map(|s| s.as_str()).collect();
            let missing_tables: Vec<String> = EXPECTED_TABLES
                .iter()
                .filter(|name| !table_set.contains(**name))
                .map(|s| (*s).to_string())
                .collect();

            Ok(DatabaseHealthReport {
                connected: true,
                journal_mode,
                foreign_keys_enabled: fk == 1,
                recursive_triggers_enabled: rt == 1,
                tables,
                missing_tables,
                applied_migrations,
                items_count,
                fts_indexed_count,
            })
        })
        .await
}

fn run_fts_smoke_test_sync() -> Result<FtsSmokeTestResult, String> {
    let mut mem = Connection::open_in_memory()
        .map_err(|err| format!("No se pudo inicializar SQLite en memoria: {err}"))?;
    configure_and_migrate_connection(&mut mem)?;

    let temp_id = format!("smoke-{}", uuid::Uuid::new_v4());
    let now = utc_now_iso();
    mem.execute(
        "INSERT INTO items (id, title, author, type, status, file_path, file_format, notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'paper', 'inbox', ?4, 'pdf', ?5, ?6, ?6)",
        params![
            temp_id,
            "Filosofía Local-First",
            "Prueba de Sistema",
            format!("books/{temp_id}.pdf"),
            "Verificación de índice FTS5 sin diacríticos.",
            now,
        ],
    )
    .map_err(|err| format!("Error insertando prueba FTS5: {err}"))?;

    let match_expr = sanitize_fts_query("filosofia");
    let matched_title: Option<String> = mem
        .query_row(
            "SELECT i.title
             FROM items_fts
             INNER JOIN items i ON i.rowid = items_fts.rowid
             WHERE items_fts MATCH ?1 AND i.id = ?2
             LIMIT 1",
            params![match_expr, temp_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|err| format!("Error consultando FTS5: {err}"))?;

    Ok(FtsSmokeTestResult {
        ok: matched_title.is_some(),
        matched_title,
    })
}

/// Runs FTS5 smoke test inside an isolated in-memory SQLite database (never mutates production `library.db`).
#[tauri::command]
pub async fn db_run_fts_smoke_test() -> Result<FtsSmokeTestResult, String> {
    tauri::async_runtime::spawn_blocking(run_fts_smoke_test_sync)
        .await
        .map_err(|_| "Error interno ejecutando prueba FTS5.".to_string())?
}

// ============================================================================
// Book / Item Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_items(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
) -> Result<Vec<LibraryItem>, String> {
    let f = filter.unwrap_or_default();
    let parts = build_filter_sql(&f)?;
    if parts.empty_result {
        return Ok(Vec::new());
    }
    let sort_by = f.sort_by;
    let recent_only = f.recent_only.unwrap_or(false);
    let limit = f.limit;

    state
        .with_conn(move |conn| {
            query_list_items_with_parts(conn, parts, sort_by.as_deref(), recent_only, limit)
        })
        .await
}

#[tauri::command]
pub async fn db_list_items_with_relations(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
) -> Result<Vec<LibraryItemWithRelations>, String> {
    let f = filter.unwrap_or_default();
    let parts = build_filter_sql(&f)?;
    if parts.empty_result {
        return Ok(Vec::new());
    }
    let sort_by = f.sort_by;
    let recent_only = f.recent_only.unwrap_or(false);
    let limit = f.limit;

    state
        .with_conn(move |conn| {
            let items =
                query_list_items_with_parts(conn, parts, sort_by.as_deref(), recent_only, limit)?;
            if items.is_empty() {
                return Ok(Vec::new());
            }

            let item_ids: Vec<&str> = items.iter().map(|item| item.id.as_str()).collect();
            let ids_json = serde_json::to_string(&item_ids)
                .map_err(|err| format!("Error serializando IDs de recursos: {err}"))?;

            let mut shelves_by_item: HashMap<String, Vec<String>> = HashMap::new();
            let mut tags_by_item: HashMap<String, Vec<String>> = HashMap::new();

            {
                let mut stmt_s = conn
                    .prepare_cached(
                        "SELECT item_id, shelf_id
                         FROM item_shelves
                         WHERE item_id IN (SELECT value FROM json_each(?1))",
                    )
                    .map_err(|err| err.to_string())?;
                let shelf_rows = stmt_s
                    .query_map(params![&ids_json], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })
                    .map_err(|err| err.to_string())?;
                for pair in shelf_rows {
                    let (item_id, shelf_id) = pair.map_err(|err| err.to_string())?;
                    shelves_by_item.entry(item_id).or_default().push(shelf_id);
                }
            }

            {
                let mut stmt_t = conn
                    .prepare_cached(
                        "SELECT item_id, tag_id
                         FROM item_tags
                         WHERE item_id IN (SELECT value FROM json_each(?1))",
                    )
                    .map_err(|err| err.to_string())?;
                let tag_rows = stmt_t
                    .query_map(params![&ids_json], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })
                    .map_err(|err| err.to_string())?;
                for pair in tag_rows {
                    let (item_id, tag_id) = pair.map_err(|err| err.to_string())?;
                    tags_by_item.entry(item_id).or_default().push(tag_id);
                }
            }

            Ok(items
                .into_iter()
                .map(|item| {
                    let shelf_ids = shelves_by_item.remove(&item.id).unwrap_or_default();
                    let tag_ids = tags_by_item.remove(&item.id).unwrap_or_default();
                    LibraryItemWithRelations {
                        item,
                        shelf_ids,
                        tag_ids,
                    }
                })
                .collect())
        })
        .await
}

#[tauri::command]
pub async fn db_get_item_by_id(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<Option<LibraryItem>, String> {
    state
        .with_conn(move |conn| query_item_by_id_internal(conn, &id))
        .await
}

#[tauri::command]
pub async fn db_get_item_with_relations_by_id(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<Option<LibraryItemWithRelations>, String> {
    state
        .with_conn(move |conn| {
            let Some(item) = query_item_by_id_internal(conn, &id)? else {
                return Ok(None);
            };

            let shelf_ids: Vec<String> = {
                let mut stmt_s = conn
                    .prepare_cached("SELECT shelf_id FROM item_shelves WHERE item_id = ?1")
                    .map_err(|err| err.to_string())?;
                let rows = stmt_s
                    .query_map(params![&id], |r| r.get::<_, String>(0))
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };

            let tag_ids: Vec<String> = {
                let mut stmt_t = conn
                    .prepare_cached("SELECT tag_id FROM item_tags WHERE item_id = ?1")
                    .map_err(|err| err.to_string())?;
                let rows = stmt_t
                    .query_map(params![&id], |r| r.get::<_, String>(0))
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };

            Ok(Some(LibraryItemWithRelations {
                item,
                shelf_ids,
                tag_ids,
            }))
        })
        .await
}

#[tauri::command]
pub async fn db_create_item(
    state: tauri::State<'_, DbState>,
    input: CreateItemInput,
) -> Result<LibraryItem, String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        // Validate and clean inputs BEFORE locking DB mutex.
        let id = match input.id {
            Some(raw) => {
                validate_item_id(&raw)?;
                raw
            }
            None => uuid::Uuid::new_v4().to_string(),
        };
        let title = clean_bounded_text(input.title.trim(), MAX_TITLE_LEN);
        if title.is_empty() {
            return Err("El título del recurso no puede estar vacío.".to_string());
        }
        let author =
            clean_bounded_text(input.author.as_deref().unwrap_or("").trim(), MAX_AUTHOR_LEN);
        let item_type =
            validate_item_type(input.item_type.as_deref().unwrap_or("unsorted"))?.to_string();
        let status = validate_item_status(input.status.as_deref().unwrap_or("inbox"))?.to_string();
        let file_format = validate_file_format(&input.file_format)?.to_string();
        validate_item_file_path(&input.file_path)?;
        if let Some(ref cover) = input.cover_path {
            validate_cover_relative_path(cover)?;
        }
        let file_size = input.file_size.unwrap_or(0).max(0);
        let page_count = input.page_count.unwrap_or(0).max(0);
        let current_page = input.current_page.unwrap_or(0).max(0);
        let is_favorite = if input.is_favorite.unwrap_or(0) == 1 {
            1
        } else {
            0
        };
        let notes = clean_bounded_text(input.notes.as_deref().unwrap_or(""), MAX_TEXT_FIELD_LEN);
        let now = utc_now_iso();

        let conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;
        let sql = format!(
            "INSERT INTO items (
                id, title, author, type, status, file_path, cover_path,
                file_format, file_hash, file_size, page_count, current_page,
                is_favorite, notes, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             RETURNING {ITEMS_COLUMNS}"
        );
        let mut stmt = conn
            .prepare_cached(&sql)
            .map_err(|err| format!("No se pudo preparar la creación del recurso: {err}"))?;
        stmt.query_row(
            params![
                id,
                title,
                author,
                item_type,
                status,
                input.file_path,
                input.cover_path,
                file_format,
                input.file_hash,
                file_size,
                page_count,
                current_page,
                is_favorite,
                notes,
                now,
                now,
            ],
            map_library_item,
        )
        .map_err(|err| format!("No se pudo guardar el recurso: {err}"))
    })
    .await
    .map_err(|_| "Error interno al crear el recurso.".to_string())?
}

#[tauri::command]
pub async fn db_update_item(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateItemInput,
) -> Result<Option<LibraryItem>, String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        // Validate and clean inputs BEFORE locking DB mutex.
        let mut assignments: Vec<String> = Vec::new();
        let mut values: Vec<Value> = Vec::new();

        if let Some(title) = patch.title {
            let cleaned = clean_bounded_text(title.trim(), MAX_TITLE_LEN);
            if cleaned.is_empty() {
                return Err("El título no puede estar vacío.".to_string());
            }
            values.push(Value::Text(cleaned));
            assignments.push(format!("title = ?{}", values.len()));
        }
        if let Some(author) = patch.author {
            values.push(Value::Text(clean_bounded_text(
                author.trim(),
                MAX_AUTHOR_LEN,
            )));
            assignments.push(format!("author = ?{}", values.len()));
        }
        if let Some(item_type) = patch.item_type {
            validate_item_type(&item_type)?;
            values.push(Value::Text(item_type));
            assignments.push(format!("type = ?{}", values.len()));
        }
        if let Some(status) = patch.status {
            validate_item_status(&status)?;
            values.push(Value::Text(status));
            assignments.push(format!("status = ?{}", values.len()));
        }
        if let Some(cover_opt) = patch.cover_path {
            if let Some(ref cover) = cover_opt {
                validate_cover_relative_path(cover)?;
                values.push(Value::Text(cover.clone()));
            } else {
                values.push(Value::Null);
            }
            assignments.push(format!("cover_path = ?{}", values.len()));
        }
        if let Some(page_count) = patch.page_count {
            if page_count < 0 {
                return Err("El conteo de páginas no puede ser negativo.".to_string());
            }
            values.push(Value::Integer(page_count));
            assignments.push(format!("page_count = ?{}", values.len()));
        }
        if let Some(current_page) = patch.current_page {
            if current_page < 0 {
                return Err("La página actual no puede ser negativa.".to_string());
            }
            values.push(Value::Integer(current_page));
            assignments.push(format!("current_page = ?{}", values.len()));
        }
        if let Some(is_favorite) = patch.is_favorite {
            if is_favorite != 0 && is_favorite != 1 {
                return Err("Valor de favorito inválido.".to_string());
            }
            values.push(Value::Integer(is_favorite));
            assignments.push(format!("is_favorite = ?{}", values.len()));
        }
        if let Some(notes) = patch.notes {
            values.push(Value::Text(clean_bounded_text(&notes, MAX_TEXT_FIELD_LEN)));
            assignments.push(format!("notes = ?{}", values.len()));
        }
        if let Some(last_opened_opt) = patch.last_opened_at {
            match last_opened_opt {
                Some(ts) => values.push(Value::Text(clean_bounded_text(&ts, 64))),
                None => values.push(Value::Null),
            }
            assignments.push(format!("last_opened_at = ?{}", values.len()));
        }

        let conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;

        if assignments.is_empty() {
            return query_item_by_id_internal(&conn, &id);
        }

        let now = utc_now_iso();
        values.push(Value::Text(now));
        assignments.push(format!("updated_at = ?{}", values.len()));
        values.push(Value::Text(id));

        let sql = format!(
            "UPDATE items SET {} WHERE id = ?{} RETURNING {ITEMS_COLUMNS}",
            assignments.join(", "),
            values.len()
        );
        let mut stmt = conn
            .prepare_cached(&sql)
            .map_err(|err| format!("Error preparando actualización de recurso: {err}"))?;
        stmt.query_row(params_from_iter(values.iter()), map_library_item)
            .optional()
            .map_err(|err| format!("Error actualizando recurso: {err}"))
    })
    .await
    .map_err(|_| "Error interno al actualizar recurso.".to_string())?
}

#[tauri::command]
pub async fn db_delete_item(state: tauri::State<'_, DbState>, id: String) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            conn.prepare_cached("DELETE FROM items WHERE id = ?1")
                .map_err(|err| format!("Error preparando eliminación de recurso: {err}"))?
                .execute(params![id])
                .map_err(|err| format!("Error eliminando recurso: {err}"))?;
            Ok(())
        })
        .await
}

#[tauri::command]
pub async fn db_bulk_update_items_status(
    state: tauri::State<'_, DbState>,
    ids: Vec<String>,
    status: String,
) -> Result<(), String> {
    validate_item_status(&status)?;
    let unique = dedup_bulk_ids(ids)?;
    if unique.is_empty() {
        return Ok(());
    }
    let ids_json = serde_json::to_string(&unique)
        .map_err(|err| format!("Error serializando IDs en lote: {err}"))?;

    state
        .with_conn(move |conn| {
            let now = utc_now_iso();
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| format!("Error iniciando transacción: {err}"))?;
            {
                let mut stmt = tx
                    .prepare_cached(
                        "UPDATE items
                         SET status = ?1, updated_at = ?2
                         WHERE id IN (SELECT value FROM json_each(?3))",
                    )
                    .map_err(|err| format!("Error preparando actualización en lote: {err}"))?;
                stmt.execute(params![status, now, ids_json])
                    .map_err(|err| format!("Error actualizando estados en lote: {err}"))?;
            }
            tx.commit()
                .map_err(|err| format!("Error confirmando transacción: {err}"))
        })
        .await
}

#[tauri::command]
pub async fn db_get_items_file_paths_by_ids(
    state: tauri::State<'_, DbState>,
    ids: Vec<String>,
) -> Result<Vec<ItemFilePathsRow>, String> {
    let unique = dedup_bulk_ids(ids)?;
    if unique.is_empty() {
        return Ok(Vec::new());
    }
    let ids_json = serde_json::to_string(&unique)
        .map_err(|err| format!("Error serializando IDs solicitados: {err}"))?;

    state
        .with_conn(move |conn| {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT id, file_path, cover_path
                     FROM items
                     WHERE id IN (SELECT value FROM json_each(?1))",
                )
                .map_err(|err| err.to_string())?;
            let mapped = stmt
                .query_map(params![ids_json], |r| {
                    Ok(ItemFilePathsRow {
                        id: r.get(0)?,
                        file_path: r.get(1)?,
                        cover_path: r.get(2)?,
                    })
                })
                .map_err(|err| err.to_string())?;
            let mut rows_out = Vec::new();
            for row in mapped {
                rows_out.push(row.map_err(|err| err.to_string())?);
            }
            Ok(rows_out)
        })
        .await
}

/// Atomically deletes items in a single transaction and returns their deleted file/cover paths.
#[tauri::command]
pub async fn db_bulk_delete_items(
    state: tauri::State<'_, DbState>,
    ids: Vec<String>,
) -> Result<Vec<ItemFilePathsRow>, String> {
    let unique = dedup_bulk_ids(ids)?;
    if unique.is_empty() {
        return Ok(Vec::new());
    }
    let ids_json = serde_json::to_string(&unique)
        .map_err(|err| format!("Error serializando IDs para eliminación: {err}"))?;

    state
        .with_conn(move |conn| {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| format!("Error iniciando transacción de eliminación: {err}"))?;
            let deleted: Vec<ItemFilePathsRow> = {
                let mut stmt = tx
                    .prepare_cached(
                        "DELETE FROM items
                         WHERE id IN (SELECT value FROM json_each(?1))
                         RETURNING id, file_path, cover_path",
                    )
                    .map_err(|err| err.to_string())?;
                let mapped = stmt
                    .query_map(params![ids_json], |r| {
                        Ok(ItemFilePathsRow {
                            id: r.get(0)?,
                            file_path: r.get(1)?,
                            cover_path: r.get(2)?,
                        })
                    })
                    .map_err(|err| err.to_string())?;
                mapped
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };
            tx.commit()
                .map_err(|err| format!("Error confirmando eliminación en lote: {err}"))?;
            Ok(deleted)
        })
        .await
}

/// Atomically updates reading progress inside a `BEGIN IMMEDIATE` transaction without clobbering concurrent status edits.
fn save_reading_progress(
    conn: &mut Connection,
    input: SaveReadingProgressInput,
) -> Result<Option<LibraryItem>, String> {
    if !input.current_page.is_finite() {
        return Err("La página actual no es un número válido.".to_string());
    }
    let input_page_count = match input.page_count {
        Some(v) if v.is_finite() && v > 0.0 => Some(v.floor() as i64),
        Some(v) if !v.is_finite() => {
            return Err("El total de páginas no es un número válido.".to_string())
        }
        _ => None,
    };

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| format!("Error iniciando transacción de progreso: {err}"))?;

    let existing: Option<(i64, String)> = {
        let mut stmt = tx
            .prepare_cached("SELECT page_count, status FROM items WHERE id = ?1 LIMIT 1")
            .map_err(|err| format!("Error consultando progreso actual: {err}"))?;
        stmt.query_row(params![&input.item_id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })
        .optional()
        .map_err(|err| format!("Error leyendo progreso actual: {err}"))?
    };

    let Some((existing_page_count, existing_status)) = existing else {
        return Ok(None);
    };

    let resolved_page_count = input_page_count.unwrap_or(existing_page_count).max(0);
    let floored_page = (input.current_page.floor() as i64).max(1);
    let clamped_page = if resolved_page_count > 0 {
        floored_page.min(resolved_page_count)
    } else {
        floored_page
    };

    let next_status = match input.mark_finished {
        Some(true) => "finished",
        Some(false) if existing_status == "finished" => "reading",
        None if existing_status == "inbox" || existing_status == "to_read" => "reading",
        _ => existing_status.as_str(),
    };

    let now = utc_now_iso();
    let update_sql = format!(
        "UPDATE items
         SET current_page = ?1,
             page_count = ?2,
             status = ?3,
             last_opened_at = ?4,
             updated_at = ?4
         WHERE id = ?5
         RETURNING {ITEMS_COLUMNS}"
    );
    let updated = {
        let mut stmt = tx
            .prepare_cached(&update_sql)
            .map_err(|err| format!("Error preparando progreso de lectura: {err}"))?;
        stmt.query_row(
            params![
                clamped_page,
                resolved_page_count,
                next_status,
                now,
                input.item_id
            ],
            map_library_item,
        )
        .optional()
        .map_err(|err| format!("Error guardando progreso de lectura: {err}"))?
    };

    tx.commit()
        .map_err(|err| format!("Error confirmando progreso de lectura: {err}"))?;
    Ok(updated)
}

#[tauri::command]
pub async fn db_save_reading_progress(
    state: tauri::State<'_, DbState>,
    input: SaveReadingProgressInput,
) -> Result<Option<LibraryItem>, String> {
    state
        .with_conn(move |conn| save_reading_progress(conn, input))
        .await
}

#[tauri::command]
pub async fn db_search_items_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    limit: Option<i64>,
) -> Result<Vec<FtsSearchResult>, String> {
    let match_expr = sanitize_fts_query(&query);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }
    let safe_limit = clamp_limit(limit, 40, 200);

    state
        .with_conn(move |conn| {
            let sql = format!(
                "SELECT {ITEMS_COLUMNS_ALIASED}, bm25(items_fts) AS fts_rank
                 FROM items_fts
                 INNER JOIN items i ON i.rowid = items_fts.rowid
                 WHERE items_fts MATCH ?1
                 ORDER BY fts_rank ASC
                 LIMIT ?2"
            );
            let mut stmt = conn
                .prepare_cached(&sql)
                .map_err(|err| format!("Error preparando búsqueda FTS5: {err}"))?;
            let rows = stmt
                .query_map(params![match_expr, safe_limit], |r| {
                    let item = map_library_item(r)?;
                    let rank: f64 = r.get(17)?;
                    Ok(FtsSearchResult { item, rank })
                })
                .map_err(|err| format!("Error ejecutando búsqueda FTS5: {err}"))?;

            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|err| err.to_string())?);
            }
            Ok(out)
        })
        .await
}

#[tauri::command]
pub async fn db_get_item_counts_by_type(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
) -> Result<HashMap<String, i64>, String> {
    let mut f = filter.unwrap_or_default();
    f.item_type = None;
    let parts = build_filter_sql(&f)?;

    let mut counts: HashMap<String, i64> = [
        "all", "book", "summary", "article", "paper", "course", "unsorted",
    ]
    .into_iter()
    .map(|k| (k.to_string(), 0))
    .collect();

    if parts.empty_result {
        return Ok(counts);
    }

    state
        .with_conn(move |conn| {
            let sql = format!(
                "SELECT i.type, COUNT(*) AS count FROM items i {} GROUP BY i.type",
                parts.where_sql
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map(params_from_iter(parts.params.iter()), |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|err| err.to_string())?;

            let mut total = 0i64;
            for row in rows {
                let (k, c) = row.map_err(|err| err.to_string())?;
                counts.insert(k, c);
                total += c;
            }
            counts.insert("all".to_string(), total);
            Ok(counts)
        })
        .await
}

#[tauri::command]
pub async fn db_get_item_counts_by_status(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
) -> Result<HashMap<String, i64>, String> {
    let mut f = filter.unwrap_or_default();
    f.status = None;
    let parts = build_filter_sql(&f)?;

    let mut counts: HashMap<String, i64> = [
        "all",
        "inbox",
        "to_read",
        "reading",
        "reference",
        "finished",
    ]
    .into_iter()
    .map(|k| (k.to_string(), 0))
    .collect();

    if parts.empty_result {
        return Ok(counts);
    }

    state
        .with_conn(move |conn| {
            let sql = format!(
                "SELECT i.status, COUNT(*) AS count FROM items i {} GROUP BY i.status",
                parts.where_sql
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map(params_from_iter(parts.params.iter()), |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|err| err.to_string())?;

            let mut total = 0i64;
            for row in rows {
                let (k, c) = row.map_err(|err| err.to_string())?;
                counts.insert(k, c);
                total += c;
            }
            counts.insert("all".to_string(), total);
            Ok(counts)
        })
        .await
}

#[tauri::command]
pub async fn db_get_navigation_counts(
    state: tauri::State<'_, DbState>,
    local_date: Option<String>,
) -> Result<NavigationCounts, String> {
    if let Some(ref d) = local_date {
        validate_iso_date_key(d)?;
    }
    state
        .with_conn(move |conn| {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT
                        (SELECT COUNT(*) FROM items WHERE status = 'inbox'),
                        (SELECT COUNT(*) FROM items),
                        (SELECT COUNT(*) FROM items WHERE is_favorite = 1),
                        (SELECT COUNT(*) FROM items WHERE last_opened_at IS NOT NULL),
                        (SELECT COUNT(*) FROM highlights),
                        (SELECT COUNT(*) FROM notes),
                        (SELECT COUNT(*) FROM flashcards WHERE is_suspended = 0 AND due_date <= COALESCE(?1, date('now', 'localtime')))",
                )
                .map_err(|err| format!("Error preparando conteos de navegación: {err}"))?;
            stmt.query_row(params![local_date], |r| {
                Ok(NavigationCounts {
                    inbox: r.get(0)?,
                    all: r.get(1)?,
                    favorites: r.get(2)?,
                    recent: r.get(3)?,
                    highlights: r.get(4)?,
                    notes: r.get(5)?,
                    due_flashcards: r.get(6)?,
                })
            })
            .map_err(|err| format!("Error consultando conteos de navegación: {err}"))
        })
        .await
}

#[tauri::command]
pub async fn db_has_sample_items(state: tauri::State<'_, DbState>) -> Result<bool, String> {
    state
        .with_conn(|conn| {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT EXISTS(SELECT 1 FROM items WHERE file_path GLOB 'sample/*')",
                )
                .map_err(|err| format!("Error verificando colección de ejemplo: {err}"))?;
            let exists: i64 = stmt
                .query_row([], |r| r.get(0))
                .map_err(|err| format!("Error consultando colección de ejemplo: {err}"))?;
            Ok(exists != 0)
        })
        .await
}

#[tauri::command]
pub async fn db_list_all_file_hashes(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<String>, String> {
    state
        .with_conn(|conn| {
            let mut stmt = conn
                .prepare_cached("SELECT file_hash FROM items WHERE file_hash IS NOT NULL")
                .map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            Ok(rows)
        })
        .await
}

// ============================================================================
// Shelf Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_shelves_with_counts(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<ShelfWithCount>, String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        // Hold DB mutex only for the two SELECT queries; aggregate the shelf tree after unlocking.
        let (shelves, links) = {
            let conn = conn_arc
                .lock()
                .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;
            let shelves_sql = format!(
                "SELECT {SHELF_COLUMNS} FROM shelves ORDER BY sort_order ASC, name COLLATE NOCASE ASC"
            );
            let shelves: Vec<Shelf> = {
                let mut stmt_s = conn
                    .prepare_cached(&shelves_sql)
                    .map_err(|err| err.to_string())?;
                let rows = stmt_s
                    .query_map([], map_shelf)
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };

            let links: Vec<(String, String)> = {
                let mut stmt_l = conn
                    .prepare_cached("SELECT item_id, shelf_id FROM item_shelves")
                    .map_err(|err| err.to_string())?;
                let rows = stmt_l
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };
            (shelves, links)
        };

        Ok(aggregate_shelf_counts(shelves, links))
    })
    .await
    .map_err(|_| "Error interno listando estanterías.".to_string())?
}

#[tauri::command]
pub async fn db_create_shelf(
    state: tauri::State<'_, DbState>,
    input: CreateShelfInput,
) -> Result<Shelf, String> {
    let name = clean_bounded_text(input.name.trim(), 160);
    if name.is_empty() {
        return Err("El nombre de la estantería no puede estar vacío.".to_string());
    }
    let category =
        validate_shelf_category(input.category.as_deref().unwrap_or("custom"))?.to_string();
    let sort_order = input.sort_order.unwrap_or(0);
    let parent_id = input.parent_id;

    state
        .with_conn(move |conn| {
            let id = uuid::Uuid::new_v4().to_string();
            let now = utc_now_iso();
            let sql = format!(
                "INSERT INTO shelves (id, name, parent_id, category, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 RETURNING {SHELF_COLUMNS}"
            );
            let mut stmt = conn
                .prepare_cached(&sql)
                .map_err(|err| format!("Error preparando creación de estantería: {err}"))?;
            stmt.query_row(
                params![id, name, parent_id, category, sort_order, now, now],
                map_shelf,
            )
            .map_err(|err| format!("Error creando estantería: {err}"))
        })
        .await
}

/// Atomically updates a shelf inside `BEGIN IMMEDIATE` with a recursive-CTE cycle guard.
#[tauri::command]
pub async fn db_update_shelf(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateShelfInput,
) -> Result<Option<Shelf>, String> {
    // Validate and prepare update assignments BEFORE locking DB mutex or starting a transaction.
    let new_parent_check = match &patch.parent_id {
        Some(Some(new_parent)) => {
            if new_parent == &id {
                return Err("Una estantería no puede ser su propio padre.".to_string());
            }
            Some(new_parent.clone())
        }
        _ => None,
    };

    let mut assignments = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(name) = patch.name {
        let trimmed = clean_bounded_text(name.trim(), 160);
        if trimmed.is_empty() {
            return Err("El nombre de la estantería no puede estar vacío.".to_string());
        }
        values.push(Value::Text(trimmed));
        assignments.push(format!("name = ?{}", values.len()));
    }
    if let Some(parent_opt) = patch.parent_id {
        match parent_opt {
            Some(pid) => values.push(Value::Text(pid)),
            None => values.push(Value::Null),
        }
        assignments.push(format!("parent_id = ?{}", values.len()));
    }
    if let Some(category) = patch.category {
        validate_shelf_category(&category)?;
        values.push(Value::Text(category));
        assignments.push(format!("category = ?{}", values.len()));
    }
    if let Some(sort_order) = patch.sort_order {
        values.push(Value::Integer(sort_order));
        assignments.push(format!("sort_order = ?{}", values.len()));
    }

    state
        .with_conn(move |conn| {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| format!("Error iniciando transacción de estantería: {err}"))?;

            if let Some(ref new_parent) = new_parent_check {
                // Atomic recursive CTE verifies `new_parent` is not `id` or any descendant of `id`.
                let creates_cycle: bool = {
                    let mut stmt = tx
                        .prepare_cached(
                            "WITH RECURSIVE descendants(sid) AS (
                                SELECT ?1
                                UNION
                                SELECT s.id FROM shelves s INNER JOIN descendants d ON s.parent_id = d.sid
                             )
                             SELECT EXISTS(SELECT 1 FROM descendants WHERE sid = ?2)",
                        )
                        .map_err(|err| format!("Error verificando ciclos de estantería: {err}"))?;
                    stmt.query_row(params![&id, new_parent], |r| r.get::<_, i64>(0))
                        .map(|v| v != 0)
                        .map_err(|err| format!("Error verificando ciclos de estantería: {err}"))?
                };
                if creates_cycle {
                    return Err(
                        "No se puede mover una estantería dentro de sus propias sub-estanterías."
                            .to_string(),
                    );
                }
            }

            let updated: Option<Shelf> = if assignments.is_empty() {
                let select_sql = format!("SELECT {SHELF_COLUMNS} FROM shelves WHERE id = ?1 LIMIT 1");
                let mut stmt = tx
                    .prepare_cached(&select_sql)
                    .map_err(|err| err.to_string())?;
                stmt.query_row(params![&id], map_shelf)
                    .optional()
                    .map_err(|err| err.to_string())?
            } else {
                let now = utc_now_iso();
                values.push(Value::Text(now));
                assignments.push(format!("updated_at = ?{}", values.len()));
                values.push(Value::Text(id));

                let update_sql = format!(
                    "UPDATE shelves SET {} WHERE id = ?{} RETURNING {SHELF_COLUMNS}",
                    assignments.join(", "),
                    values.len()
                );
                let mut stmt = tx
                    .prepare_cached(&update_sql)
                    .map_err(|err| format!("Error preparando actualización de estantería: {err}"))?;
                stmt.query_row(params_from_iter(values.iter()), map_shelf)
                    .optional()
                    .map_err(|err| format!("Error actualizando estantería: {err}"))?
            };

            tx.commit().map_err(|err| err.to_string())?;
            Ok(updated)
        })
        .await
}

#[tauri::command]
pub async fn db_delete_shelf(state: tauri::State<'_, DbState>, id: String) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            conn.prepare_cached("DELETE FROM shelves WHERE id = ?1")
                .map_err(|err| format!("Error preparando eliminación de estantería: {err}"))?
                .execute(params![id])
                .map_err(|err| format!("Error eliminando estantería: {err}"))?;
            Ok(())
        })
        .await
}

#[tauri::command]
pub async fn db_assign_item_to_shelf(
    state: tauri::State<'_, DbState>,
    item_id: String,
    shelf_id: String,
) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            // Uses targeted ON CONFLICT DO NOTHING so foreign-key violations still fail loudly.
            conn.prepare_cached(
                "INSERT INTO item_shelves (item_id, shelf_id) VALUES (?1, ?2)
                 ON CONFLICT(item_id, shelf_id) DO NOTHING",
            )
            .map_err(|err| format!("Error preparando asignación a estantería: {err}"))?
            .execute(params![item_id, shelf_id])
            .map_err(|err| format!("Error asignando libro a estantería: {err}"))?;
            Ok(())
        })
        .await
}

#[tauri::command]
pub async fn db_remove_item_from_shelf(
    state: tauri::State<'_, DbState>,
    item_id: String,
    shelf_id: String,
) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            conn.prepare_cached("DELETE FROM item_shelves WHERE item_id = ?1 AND shelf_id = ?2")
                .map_err(|err| format!("Error preparando desasignación de estantería: {err}"))?
                .execute(params![item_id, shelf_id])
                .map_err(|err| format!("Error quitando libro de estantería: {err}"))?;
            Ok(())
        })
        .await
}

#[tauri::command]
pub async fn db_bulk_assign_items_to_shelf(
    state: tauri::State<'_, DbState>,
    item_ids: Vec<String>,
    shelf_id: String,
) -> Result<(), String> {
    let unique = dedup_bulk_ids(item_ids)?;
    if unique.is_empty() {
        return Ok(());
    }

    state
        .with_conn(move |conn| {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| err.to_string())?;
            {
                let mut stmt = tx
                    .prepare_cached(
                        "INSERT INTO item_shelves (item_id, shelf_id) VALUES (?1, ?2)
                         ON CONFLICT(item_id, shelf_id) DO NOTHING",
                    )
                    .map_err(|err| err.to_string())?;
                for item_id in &unique {
                    stmt.execute(params![item_id, &shelf_id])
                        .map_err(|err| format!("Error asignando elementos en lote: {err}"))?;
                }
            }
            tx.commit().map_err(|err| err.to_string())
        })
        .await
}

#[tauri::command]
pub async fn db_bulk_remove_items_from_shelf(
    state: tauri::State<'_, DbState>,
    item_ids: Vec<String>,
    shelf_id: String,
) -> Result<(), String> {
    let unique = dedup_bulk_ids(item_ids)?;
    if unique.is_empty() {
        return Ok(());
    }
    let ids_json = serde_json::to_string(&unique)
        .map_err(|err| format!("Error serializando IDs en lote: {err}"))?;

    state
        .with_conn(move |conn| {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| err.to_string())?;
            {
                let mut stmt = tx
                    .prepare_cached(
                        "DELETE FROM item_shelves
                         WHERE shelf_id = ?1
                           AND item_id IN (SELECT value FROM json_each(?2))",
                    )
                    .map_err(|err| err.to_string())?;
                stmt.execute(params![shelf_id, ids_json])
                    .map_err(|err| err.to_string())?;
            }
            tx.commit().map_err(|err| err.to_string())
        })
        .await
}

// ============================================================================
// Tag Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_tags_with_counts(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<TagWithCount>, String> {
    state
        .with_conn(|conn| {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT t.id, t.name, t.color, t.created_at, COUNT(it.item_id) AS item_count
                     FROM tags t
                     LEFT JOIN item_tags it ON it.tag_id = t.id
                     GROUP BY t.id
                     ORDER BY t.name COLLATE NOCASE ASC",
                )
                .map_err(|err| err.to_string())?;

            let rows = stmt
                .query_map([], |r| {
                    Ok(TagWithCount {
                        tag: map_tag(r)?,
                        item_count: r.get(4)?,
                    })
                })
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;

            Ok(rows)
        })
        .await
}

#[tauri::command]
pub async fn db_create_tag(
    state: tauri::State<'_, DbState>,
    input: CreateTagInput,
) -> Result<Tag, String> {
    let name = clean_bounded_text(input.name.trim(), 80);
    if name.is_empty() {
        return Err("El nombre de la etiqueta no puede estar vacío.".to_string());
    }
    if let Some(ref color) = input.color {
        validate_hex_color(color)?;
    }
    let color = input.color;

    state
        .with_conn(move |conn| {
            let id = uuid::Uuid::new_v4().to_string();
            let now = utc_now_iso();
            let sql = format!(
                "INSERT INTO tags (id, name, color, created_at)
                 VALUES (?1, ?2, ?3, ?4)
                 RETURNING {TAG_COLUMNS}"
            );
            let mut stmt = conn
                .prepare_cached(&sql)
                .map_err(|err| format!("Error preparando creación de etiqueta: {err}"))?;
            stmt.query_row(params![id, name, color, now], map_tag)
                .map_err(|err| format!("Error creando etiqueta: {err}"))
        })
        .await
}

#[tauri::command]
pub async fn db_update_tag(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateTagInput,
) -> Result<Option<Tag>, String> {
    let mut assignments = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(name) = patch.name {
        let trimmed = clean_bounded_text(name.trim(), 80);
        if trimmed.is_empty() {
            return Err("El nombre de la etiqueta no puede estar vacío.".to_string());
        }
        values.push(Value::Text(trimmed));
        assignments.push(format!("name = ?{}", values.len()));
    }
    if let Some(color_opt) = patch.color {
        match color_opt {
            Some(color) => {
                validate_hex_color(&color)?;
                values.push(Value::Text(color));
            }
            None => values.push(Value::Null),
        }
        assignments.push(format!("color = ?{}", values.len()));
    }

    state
        .with_conn(move |conn| {
            if assignments.is_empty() {
                let sql = format!("SELECT {TAG_COLUMNS} FROM tags WHERE id = ?1 LIMIT 1");
                let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
                return stmt
                    .query_row(params![id], map_tag)
                    .optional()
                    .map_err(|err| err.to_string());
            }

            values.push(Value::Text(id));
            let sql = format!(
                "UPDATE tags SET {} WHERE id = ?{} RETURNING {TAG_COLUMNS}",
                assignments.join(", "),
                values.len()
            );
            let mut stmt = conn
                .prepare_cached(&sql)
                .map_err(|err| format!("Error preparando actualización de etiqueta: {err}"))?;
            stmt.query_row(params_from_iter(values.iter()), map_tag)
                .optional()
                .map_err(|err| format!("Error actualizando etiqueta: {err}"))
        })
        .await
}

#[tauri::command]
pub async fn db_delete_tag(state: tauri::State<'_, DbState>, id: String) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            conn.prepare_cached("DELETE FROM tags WHERE id = ?1")
                .map_err(|err| err.to_string())?
                .execute(params![id])
                .map_err(|err| err.to_string())?;
            Ok(())
        })
        .await
}

#[tauri::command]
pub async fn db_assign_tag_to_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
    tag_id: String,
) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            conn.prepare_cached(
                "INSERT INTO item_tags (item_id, tag_id) VALUES (?1, ?2)
                 ON CONFLICT(item_id, tag_id) DO NOTHING",
            )
            .map_err(|err| format!("Error preparando asignación de etiqueta: {err}"))?
            .execute(params![item_id, tag_id])
            .map_err(|err| format!("Error asignando etiqueta: {err}"))?;
            Ok(())
        })
        .await
}

#[tauri::command]
pub async fn db_remove_tag_from_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
    tag_id: String,
) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            conn.prepare_cached("DELETE FROM item_tags WHERE item_id = ?1 AND tag_id = ?2")
                .map_err(|err| err.to_string())?
                .execute(params![item_id, tag_id])
                .map_err(|err| err.to_string())?;
            Ok(())
        })
        .await
}

// ============================================================================
// Highlight Commands
// ============================================================================

#[tauri::command]
pub async fn db_get_highlight_by_id(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<Option<Highlight>, String> {
    state
        .with_conn(move |conn| {
            let sql = format!("SELECT {HIGHLIGHT_COLUMNS} FROM highlights WHERE id = ?1 LIMIT 1");
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            stmt.query_row(params![id], map_highlight)
                .optional()
                .map_err(|err| err.to_string())
        })
        .await
}

#[tauri::command]
pub async fn db_list_highlights_with_items(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<HighlightWithItem>, String> {
    state
        .with_conn(|conn| {
            let sql = format!(
                "SELECT {HIGHLIGHT_WITH_ITEM_COLUMNS}
                 FROM highlights h
                 INNER JOIN items i ON i.id = h.item_id
                 ORDER BY h.created_at DESC"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map([], map_highlight_with_item)
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            Ok(rows)
        })
        .await
}

#[tauri::command]
pub async fn db_list_highlights_by_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
) -> Result<Vec<Highlight>, String> {
    state
        .with_conn(move |conn| {
            let sql = format!(
                "SELECT {HIGHLIGHT_COLUMNS}
                 FROM highlights
                 WHERE item_id = ?1
                 ORDER BY CASE WHEN page_number IS NULL THEN 1 ELSE 0 END,
                          page_number ASC, created_at ASC"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map(params![item_id], map_highlight)
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            Ok(rows)
        })
        .await
}

fn insert_highlight(conn: &Connection, input: CreateHighlightInput) -> Result<Highlight, String> {
    let quote_text = clean_bounded_text(input.quote_text.trim(), MAX_TEXT_FIELD_LEN);
    if quote_text.is_empty() {
        return Err("La cita del subrayado no puede estar vacía.".to_string());
    }
    let color = validate_highlight_color(input.color.as_deref().unwrap_or("amber"))?.to_string();
    if let Some(p) = input.page_number {
        if p <= 0 {
            return Err("El número de página del subrayado debe ser positivo.".to_string());
        }
    }
    let note_md = clean_bounded_text(
        input.note_markdown.as_deref().unwrap_or(""),
        MAX_TEXT_FIELD_LEN,
    );
    let cfi = input.location_cfi.map(|c| clean_bounded_text(&c, 512));
    let id = uuid::Uuid::new_v4().to_string();
    let now = utc_now_iso();

    let sql = format!(
        "INSERT INTO highlights (
            id, item_id, quote_text, note_markdown, page_number, location_cfi, color,
            created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         RETURNING {HIGHLIGHT_COLUMNS}"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| format!("Error preparando subrayado: {err}"))?;
    stmt.query_row(
        params![
            id,
            input.item_id,
            quote_text,
            note_md,
            input.page_number,
            cfi,
            color,
            now,
            now
        ],
        map_highlight,
    )
    .map_err(|err| format!("Error guardando subrayado: {err}"))
}

#[tauri::command]
pub async fn db_create_highlight(
    state: tauri::State<'_, DbState>,
    input: CreateHighlightInput,
) -> Result<Highlight, String> {
    state
        .with_conn(move |conn| insert_highlight(conn, input))
        .await
}

#[tauri::command]
pub async fn db_update_highlight(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateHighlightInput,
) -> Result<Option<Highlight>, String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        // Validate and clean inputs BEFORE locking DB mutex.
        let mut assignments = Vec::new();
        let mut values: Vec<Value> = Vec::new();

        if let Some(quote) = patch.quote_text {
            let trimmed = clean_bounded_text(quote.trim(), MAX_TEXT_FIELD_LEN);
            if trimmed.is_empty() {
                return Err("La cita del subrayado no puede estar vacía.".to_string());
            }
            values.push(Value::Text(trimmed));
            assignments.push(format!("quote_text = ?{}", values.len()));
        }
        if let Some(note_md) = patch.note_markdown {
            values.push(Value::Text(clean_bounded_text(
                &note_md,
                MAX_TEXT_FIELD_LEN,
            )));
            assignments.push(format!("note_markdown = ?{}", values.len()));
        }
        if let Some(page_opt) = patch.page_number {
            match page_opt {
                Some(p) if p > 0 => values.push(Value::Integer(p)),
                Some(_) => return Err("El número de página debe ser positivo.".to_string()),
                None => values.push(Value::Null),
            }
            assignments.push(format!("page_number = ?{}", values.len()));
        }
        if let Some(cfi_opt) = patch.location_cfi {
            match cfi_opt {
                Some(c) => values.push(Value::Text(clean_bounded_text(&c, 512))),
                None => values.push(Value::Null),
            }
            assignments.push(format!("location_cfi = ?{}", values.len()));
        }
        if let Some(color) = patch.color {
            validate_highlight_color(&color)?;
            values.push(Value::Text(color));
            assignments.push(format!("color = ?{}", values.len()));
        }

        let conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;

        if assignments.is_empty() {
            let sql = format!("SELECT {HIGHLIGHT_COLUMNS} FROM highlights WHERE id = ?1 LIMIT 1");
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            return stmt
                .query_row(params![id], map_highlight)
                .optional()
                .map_err(|err| err.to_string());
        }

        let now = utc_now_iso();
        values.push(Value::Text(now));
        assignments.push(format!("updated_at = ?{}", values.len()));
        values.push(Value::Text(id));

        let sql = format!(
            "UPDATE highlights SET {} WHERE id = ?{} RETURNING {HIGHLIGHT_COLUMNS}",
            assignments.join(", "),
            values.len()
        );
        let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
        stmt.query_row(params_from_iter(values.iter()), map_highlight)
            .optional()
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|_| "Error interno al actualizar subrayado.".to_string())?
}

fn search_highlights_fts(
    conn: &Connection,
    query: &str,
    color: Option<&str>,
    item_id: Option<&str>,
    limit: Option<i64>,
) -> Result<Vec<HighlightWithItem>, String> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }
    let filter_color = match color
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(c) => Some(validate_highlight_color(c)?.to_string()),
        None => None,
    };
    let filter_item_id = item_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);
    let safe_limit = clamp_limit(limit, 50, 200);

    let sql = format!(
        "SELECT {HIGHLIGHT_WITH_ITEM_COLUMNS}
         FROM highlights_fts
         INNER JOIN highlights h ON h.rowid = highlights_fts.rowid
         INNER JOIN items i ON i.id = h.item_id
         WHERE highlights_fts MATCH ?1
           AND (?2 IS NULL OR h.color = ?2)
           AND (?3 IS NULL OR h.item_id = ?3)
         ORDER BY bm25(highlights_fts) ASC, h.created_at DESC
         LIMIT ?4"
    );
    let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(
            params![match_expr, filter_color, filter_item_id, safe_limit],
            map_highlight_with_item,
        )
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn db_search_highlights_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    color: Option<String>,
    item_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<HighlightWithItem>, String> {
    state
        .with_conn(move |conn| {
            search_highlights_fts(conn, &query, color.as_deref(), item_id.as_deref(), limit)
        })
        .await
}

#[tauri::command]
pub async fn db_delete_highlight(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            conn.prepare_cached("DELETE FROM highlights WHERE id = ?1")
                .map_err(|err| err.to_string())?
                .execute(params![id])
                .map_err(|err| err.to_string())?;
            Ok(())
        })
        .await
}

// ============================================================================
// Note Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_notes_with_items(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<NoteWithItem>, String> {
    state
        .with_conn(|conn| {
            let sql = format!(
                "SELECT {NOTE_WITH_ITEM_COLUMNS}
                 FROM notes n
                 LEFT JOIN items i ON i.id = n.item_id
                 ORDER BY n.is_pinned DESC, n.updated_at DESC"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map([], map_note_with_item)
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            Ok(rows)
        })
        .await
}

#[tauri::command]
pub async fn db_count_notes_by_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
) -> Result<i64, String> {
    state
        .with_conn(move |conn| {
            let mut stmt = conn
                .prepare_cached("SELECT COUNT(*) FROM notes WHERE item_id = ?1")
                .map_err(|err| err.to_string())?;
            stmt.query_row(params![item_id], |r| r.get::<_, i64>(0))
                .map_err(|err| err.to_string())
        })
        .await
}

#[tauri::command]
pub async fn db_list_notes_by_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
) -> Result<Vec<NoteWithItem>, String> {
    state
        .with_conn(move |conn| {
            let sql = format!(
                "SELECT {NOTE_WITH_ITEM_COLUMNS}
                 FROM notes n
                 LEFT JOIN items i ON i.id = n.item_id
                 WHERE n.item_id = ?1
                 ORDER BY n.is_pinned DESC, n.updated_at DESC"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map(params![item_id], map_note_with_item)
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            Ok(rows)
        })
        .await
}

#[tauri::command]
pub async fn db_get_note_by_id(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<Option<NoteWithItem>, String> {
    state
        .with_conn(move |conn| {
            let sql = format!(
                "SELECT {NOTE_WITH_ITEM_COLUMNS}
                 FROM notes n
                 LEFT JOIN items i ON i.id = n.item_id
                 WHERE n.id = ?1
                 LIMIT 1"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            stmt.query_row(params![id], map_note_with_item)
                .optional()
                .map_err(|err| err.to_string())
        })
        .await
}

fn search_notes_fts(
    conn: &Connection,
    query: &str,
    folder: Option<&str>,
    item_id: Option<&str>,
    unlinked_only: bool,
    limit: Option<i64>,
) -> Result<Vec<NoteWithItem>, String> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }
    let filter_folder = match folder.map(str::trim) {
        None | Some("all") => None,
        Some("__root__") | Some("") => Some(String::new()),
        Some(f) => Some(f.to_string()),
    };
    let unlinked_flag: i64 = if unlinked_only { 1 } else { 0 };
    let filter_item_id = if unlinked_only {
        None
    } else {
        item_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "all" && *s != "__none__")
            .map(str::to_string)
    };
    let safe_limit = clamp_limit(limit, 50, 200);

    let sql = format!(
        "SELECT {NOTE_WITH_ITEM_COLUMNS}
         FROM notes_fts
         INNER JOIN notes n ON n.rowid = notes_fts.rowid
         LEFT JOIN items i ON i.id = n.item_id
         WHERE notes_fts MATCH ?1
           AND (?2 IS NULL OR TRIM(n.folder) = ?2)
           AND (?3 = 0 OR n.item_id IS NULL)
           AND (?4 IS NULL OR n.item_id = ?4)
         ORDER BY n.is_pinned DESC, bm25(notes_fts) ASC, n.updated_at DESC
         LIMIT ?5"
    );
    let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(
            params![
                match_expr,
                filter_folder,
                unlinked_flag,
                filter_item_id,
                safe_limit
            ],
            map_note_with_item,
        )
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn db_search_notes_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    folder: Option<String>,
    item_id: Option<String>,
    unlinked_only: Option<bool>,
    limit: Option<i64>,
) -> Result<Vec<NoteWithItem>, String> {
    state
        .with_conn(move |conn| {
            search_notes_fts(
                conn,
                &query,
                folder.as_deref(),
                item_id.as_deref(),
                unlinked_only.unwrap_or(false),
                limit,
            )
        })
        .await
}

struct PreparedNoteInsert {
    id: String,
    title: String,
    content: String,
    folder: String,
    tags_json: String,
    item_id: Option<String>,
    is_pinned: i64,
    now: String,
}

fn prepare_note_insert(input: CreateNoteInput) -> PreparedNoteInsert {
    let trimmed_title = clean_bounded_text(input.title.trim(), MAX_TITLE_LEN);
    let title = if trimmed_title.is_empty() {
        "Nota sin título".to_string()
    } else {
        trimmed_title
    };
    let content = clean_bounded_text(input.content.as_deref().unwrap_or(""), MAX_TEXT_FIELD_LEN);
    let folder = sanitize_note_folder(input.folder.as_deref().unwrap_or(""));
    let tags = normalize_note_tags(input.tags.as_deref().unwrap_or(&[]));
    let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());
    let is_pinned: i64 = if input.is_pinned.unwrap_or(false) {
        1
    } else {
        0
    };
    PreparedNoteInsert {
        id: uuid::Uuid::new_v4().to_string(),
        title,
        content,
        folder,
        tags_json,
        item_id: input.item_id,
        is_pinned,
        now: utc_now_iso(),
    }
}

fn insert_prepared_note(
    conn: &Connection,
    prepared: PreparedNoteInsert,
) -> Result<NoteWithItem, String> {
    let sql = format!(
        "INSERT INTO notes (id, title, content, folder, tags_json, item_id, is_pinned, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         RETURNING {NOTE_COLUMNS}"
    );
    let mut note = {
        let mut stmt = conn
            .prepare_cached(&sql)
            .map_err(|err| format!("Error preparando creación de nota: {err}"))?;
        stmt.query_row(
            params![
                prepared.id,
                prepared.title,
                prepared.content,
                prepared.folder,
                prepared.tags_json,
                prepared.item_id,
                prepared.is_pinned,
                prepared.now,
                prepared.now
            ],
            map_note_base,
        )
        .map_err(|err| format!("Error creando nota: {err}"))?
    };
    attach_note_item_meta(conn, &mut note)?;
    Ok(note)
}

#[cfg(test)]
fn insert_note(conn: &Connection, input: CreateNoteInput) -> Result<NoteWithItem, String> {
    insert_prepared_note(conn, prepare_note_insert(input))
}

#[tauri::command]
pub async fn db_create_note(
    state: tauri::State<'_, DbState>,
    input: CreateNoteInput,
) -> Result<NoteWithItem, String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        // Clean/normalize inputs BEFORE locking DB mutex.
        let prepared = prepare_note_insert(input);
        let conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;
        insert_prepared_note(&conn, prepared)
    })
    .await
    .map_err(|_| "Error interno al crear nota.".to_string())?
}

#[tauri::command]
pub async fn db_update_note(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateNoteInput,
) -> Result<Option<NoteWithItem>, String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        // Validate and clean inputs BEFORE locking DB mutex.
        let mut assignments = Vec::new();
        let mut values: Vec<Value> = Vec::new();

        if let Some(title) = patch.title {
            let trimmed = clean_bounded_text(title.trim(), MAX_TITLE_LEN);
            let resolved = if trimmed.is_empty() {
                "Nota sin título".to_string()
            } else {
                trimmed
            };
            values.push(Value::Text(resolved));
            assignments.push(format!("title = ?{}", values.len()));
        }
        if let Some(content) = patch.content {
            values.push(Value::Text(clean_bounded_text(
                &content,
                MAX_TEXT_FIELD_LEN,
            )));
            assignments.push(format!("content = ?{}", values.len()));
        }
        if let Some(folder) = patch.folder {
            values.push(Value::Text(sanitize_note_folder(&folder)));
            assignments.push(format!("folder = ?{}", values.len()));
        }
        if let Some(tags) = patch.tags {
            let normalized = normalize_note_tags(&tags);
            let json = serde_json::to_string(&normalized).unwrap_or_else(|_| "[]".to_string());
            values.push(Value::Text(json));
            assignments.push(format!("tags_json = ?{}", values.len()));
        }
        if let Some(item_opt) = patch.item_id {
            match item_opt {
                Some(iid) => values.push(Value::Text(iid)),
                None => values.push(Value::Null),
            }
            assignments.push(format!("item_id = ?{}", values.len()));
        }
        if let Some(is_pinned) = patch.is_pinned {
            values.push(Value::Integer(if is_pinned { 1 } else { 0 }));
            assignments.push(format!("is_pinned = ?{}", values.len()));
        }

        let conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;

        if assignments.is_empty() {
            let select_sql = format!(
                "SELECT {NOTE_WITH_ITEM_COLUMNS}
                 FROM notes n
                 LEFT JOIN items i ON i.id = n.item_id
                 WHERE n.id = ?1
                 LIMIT 1"
            );
            let mut stmt = conn
                .prepare_cached(&select_sql)
                .map_err(|err| err.to_string())?;
            return stmt
                .query_row(params![id], map_note_with_item)
                .optional()
                .map_err(|err| err.to_string());
        }

        let now = utc_now_iso();
        values.push(Value::Text(now));
        assignments.push(format!("updated_at = ?{}", values.len()));
        values.push(Value::Text(id));

        let sql = format!(
            "UPDATE notes SET {} WHERE id = ?{} RETURNING {NOTE_COLUMNS}",
            assignments.join(", "),
            values.len()
        );
        let updated = {
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            stmt.query_row(params_from_iter(values.iter()), map_note_base)
                .optional()
                .map_err(|err| err.to_string())?
        };

        if let Some(mut note) = updated {
            attach_note_item_meta(&conn, &mut note)?;
            Ok(Some(note))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(|_| "Error interno al actualizar nota.".to_string())?
}

#[tauri::command]
pub async fn db_delete_note(state: tauri::State<'_, DbState>, id: String) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            conn.prepare_cached("DELETE FROM notes WHERE id = ?1")
                .map_err(|err| err.to_string())?
                .execute(params![id])
                .map_err(|err| err.to_string())?;
            Ok(())
        })
        .await
}

// ============================================================================
// Flashcards & SRS (SM-2) Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_flashcards_with_items(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<FlashcardWithItem>, String> {
    state
        .with_conn(|conn| {
            let sql = format!(
                "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
                 FROM flashcards f
                 LEFT JOIN items i ON i.id = f.item_id
                 ORDER BY f.is_suspended ASC, f.due_date ASC, f.updated_at DESC"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map([], map_flashcard_with_item)
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            Ok(rows)
        })
        .await
}

#[tauri::command]
pub async fn db_list_due_flashcards(
    state: tauri::State<'_, DbState>,
    local_date: String,
    item_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<FlashcardWithItem>, String> {
    validate_iso_date_key(&local_date)?;
    let safe_limit = clamp_limit(limit, 200, 1000);

    state
        .with_conn(move |conn| {
            let order_clause = "ORDER BY f.due_date ASC, \
                CASE f.state \
                    WHEN 'relearning' THEN 0 \
                    WHEN 'learning' THEN 1 \
                    WHEN 'review' THEN 2 \
                    ELSE 3 \
                END ASC, \
                f.created_at ASC";
            if let Some(iid) = item_id {
                let sql = format!(
                    "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
                     FROM flashcards f
                     LEFT JOIN items i ON i.id = f.item_id
                     WHERE f.is_suspended = 0 AND f.due_date <= ?1 AND f.item_id = ?2
                     {order_clause}
                     LIMIT ?3"
                );
                let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
                let rows = stmt
                    .query_map(
                        params![local_date, iid, safe_limit],
                        map_flashcard_with_item,
                    )
                    .map_err(|err| err.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?;
                Ok(rows)
            } else {
                let sql = format!(
                    "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
                     FROM flashcards f
                     LEFT JOIN items i ON i.id = f.item_id
                     WHERE f.is_suspended = 0 AND f.due_date <= ?1
                     {order_clause}
                     LIMIT ?2"
                );
                let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
                let rows = stmt
                    .query_map(params![local_date, safe_limit], map_flashcard_with_item)
                    .map_err(|err| err.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?;
                Ok(rows)
            }
        })
        .await
}

#[tauri::command]
pub async fn db_list_flashcard_highlight_ids(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<String>, String> {
    state
        .with_conn(|conn| {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT DISTINCT highlight_id FROM flashcards WHERE highlight_id IS NOT NULL",
                )
                .map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            Ok(rows)
        })
        .await
}

#[derive(Default)]
struct FlashcardFtsFilters<'a> {
    item_id: Option<&'a str>,
    card_type: Option<&'a str>,
    status: Option<&'a str>,
    local_date: Option<&'a str>,
}

fn search_flashcards_fts(
    conn: &Connection,
    query: &str,
    filters: FlashcardFtsFilters<'_>,
    limit: Option<i64>,
) -> Result<Vec<FlashcardWithItem>, String> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }
    let filter_item_id = filters
        .item_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);
    let filter_card_type = match filters
        .card_type
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(ct) => Some(validate_flashcard_type(ct)?.to_string()),
        None => None,
    };
    let filter_status = match filters
        .status
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(st @ ("due" | "new" | "learning" | "mature" | "suspended")) => Some(st.to_string()),
        Some(_) => return Err("Estado de flashcard inválido para búsqueda.".to_string()),
        None => None,
    };
    let resolved_local_date = match filter_status.as_deref() {
        Some("due") => {
            let date_str = filters
                .local_date
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "Fecha local requerida para filtrar tarjetas pendientes.".to_string()
                })?;
            validate_iso_date_key(date_str)?;
            Some(date_str.to_string())
        }
        _ => None,
    };
    let safe_limit = clamp_limit(limit, 50, 200);

    let sql = format!(
        "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
         FROM flashcards_fts
         INNER JOIN flashcards f ON f.rowid = flashcards_fts.rowid
         LEFT JOIN items i ON i.id = f.item_id
         WHERE flashcards_fts MATCH ?1
           AND (?2 IS NULL OR f.item_id = ?2)
           AND (?3 IS NULL OR f.card_type = ?3)
           AND (
             ?4 IS NULL
             OR (?4 = 'suspended' AND f.is_suspended = 1)
             OR (?4 = 'due' AND f.is_suspended = 0 AND f.due_date <= ?5)
             OR (?4 = 'new' AND f.is_suspended = 0 AND f.state = 'new')
             OR (?4 = 'learning' AND f.is_suspended = 0 AND (f.state = 'learning' OR f.state = 'relearning'))
             OR (?4 = 'mature' AND f.is_suspended = 0 AND f.state = 'review' AND f.interval_days >= 21)
           )
         ORDER BY bm25(flashcards_fts) ASC, f.updated_at DESC
         LIMIT ?6"
    );
    let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(
            params![
                match_expr,
                filter_item_id,
                filter_card_type,
                filter_status,
                resolved_local_date,
                safe_limit
            ],
            map_flashcard_with_item,
        )
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn db_search_flashcards_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    item_id: Option<String>,
    card_type: Option<String>,
    status: Option<String>,
    local_date: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<FlashcardWithItem>, String> {
    state
        .with_conn(move |conn| {
            search_flashcards_fts(
                conn,
                &query,
                FlashcardFtsFilters {
                    item_id: item_id.as_deref(),
                    card_type: card_type.as_deref(),
                    status: status.as_deref(),
                    local_date: local_date.as_deref(),
                },
                limit,
            )
        })
        .await
}

#[tauri::command]
pub async fn db_create_flashcard(
    state: tauri::State<'_, DbState>,
    input: CreateFlashcardInput,
) -> Result<FlashcardWithItem, String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        let front = clean_bounded_text(input.front_markdown.trim(), MAX_TEXT_FIELD_LEN);
        if front.is_empty() {
            return Err("El anverso de la flashcard no puede estar vacío.".to_string());
        }
        let card_type =
            validate_flashcard_type(input.card_type.as_deref().unwrap_or("qa"))?.to_string();
        let back = clean_bounded_text(
            input.back_markdown.as_deref().unwrap_or("").trim(),
            MAX_TEXT_FIELD_LEN,
        );
        let source_quote = clean_bounded_text(
            input.source_quote.as_deref().unwrap_or("").trim(),
            MAX_TEXT_FIELD_LEN,
        );
        if let Some(p) = input.page_number {
            if p <= 0 {
                return Err("El número de página de la flashcard debe ser positivo.".to_string());
            }
        }
        let highlight_color = match input.highlight_color {
            Some(c) => Some(validate_highlight_color(&c)?.to_string()),
            None => None,
        };
        if let Some(ref d) = input.due_date {
            validate_iso_date_key(d)?;
        }

        let id = uuid::Uuid::new_v4().to_string();
        let now = utc_now_iso();

        let conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;

        let resolved_due_date = match input.due_date {
            Some(d) => d,
            None => conn
                .query_row("SELECT date('now', 'localtime')", [], |r| r.get::<_, String>(0))
                .map_err(|err| format!("Error resolviendo fecha local: {err}"))?,
        };

        conn.prepare_cached(
            "INSERT INTO flashcards (
                id, highlight_id, item_id, card_type, front_markdown, back_markdown,
                source_quote, page_number, highlight_color, state, due_date,
                interval_days, ease_factor, repetitions, lapses, is_suspended,
                last_reviewed_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'new', ?10, 0, ?11, 0, 0, 0, NULL, ?12, ?12)",
        )
        .map_err(|err| format!("Error preparando creación de flashcard: {err}"))?
        .execute(params![
            id,
            input.highlight_id,
            input.item_id,
            card_type,
            front,
            back,
            source_quote,
            input.page_number,
            highlight_color,
            resolved_due_date,
            DEFAULT_EASE_FACTOR,
            now
        ])
        .map_err(|err| format!("Error guardando flashcard: {err}"))?;

        get_flashcard_with_item_sync(&conn, &id)?
            .ok_or_else(|| "No se pudo leer la flashcard recién creada.".to_string())
    })
    .await
    .map_err(|_| "Error interno al crear flashcard.".to_string())?
}

fn build_bulk_card_content(
    card_type: &str,
    quote_text: &str,
    note_markdown: &str,
    item_title: &str,
    page_number: Option<i64>,
) -> (String, String) {
    let trimmed_quote = quote_text.trim();
    let trimmed_note = note_markdown.trim();
    if card_type == "recall" {
        (trimmed_quote.to_string(), trimmed_note.to_string())
    } else if !trimmed_note.is_empty() {
        (trimmed_note.to_string(), trimmed_quote.to_string())
    } else {
        let loc = match page_number {
            Some(p) if p > 0 => format!(" (pág. {p})"),
            _ => String::new(),
        };
        let prompt = format!("Idea clave de «{item_title}»{loc}");
        (prompt, trimmed_quote.to_string())
    }
}

#[tauri::command]
pub async fn db_bulk_create_flashcards_from_highlights(
    state: tauri::State<'_, DbState>,
    input: BulkCreateFlashcardsInput,
) -> Result<Vec<FlashcardWithItem>, String> {
    let unique_ids = dedup_bulk_ids(input.highlight_ids)?;
    if unique_ids.is_empty() {
        return Ok(Vec::new());
    }
    let due_date = input.due_date;
    validate_iso_date_key(&due_date)?;
    let card_type =
        validate_flashcard_type(input.card_type.as_deref().unwrap_or("recall"))?.to_string();
    let skip_existing = input.skip_existing.unwrap_or(true);
    let conn_arc = state.conn_arc();

    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| format!("Error iniciando transacción de flashcards: {err}"))?;

        let now = utc_now_iso();
        let mut created_ids = Vec::new();

        {
            let mut stmt_hl = tx
                .prepare_cached(
                    "SELECT h.id, h.item_id, h.quote_text, h.note_markdown, h.page_number, h.color, i.title
                     FROM highlights h
                     INNER JOIN items i ON i.id = h.item_id
                     WHERE h.id = ?1
                     LIMIT 1",
                )
                .map_err(|err| err.to_string())?;
            let mut stmt_exists = tx
                .prepare_cached("SELECT 1 FROM flashcards WHERE highlight_id = ?1 LIMIT 1")
                .map_err(|err| err.to_string())?;
            let mut stmt_insert = tx
                .prepare_cached(
                    "INSERT INTO flashcards (
                        id, highlight_id, item_id, card_type, front_markdown, back_markdown,
                        source_quote, page_number, highlight_color, state, due_date,
                        interval_days, ease_factor, repetitions, lapses, is_suspended,
                        last_reviewed_at, created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'new', ?10, 0, ?11, 0, 0, 0, NULL, ?12, ?12)",
                )
                .map_err(|err| err.to_string())?;

            for hl_id in unique_ids {
                if skip_existing {
                    let exists = stmt_exists
                        .query_row(params![&hl_id], |_| Ok(()))
                        .optional()
                        .map_err(|err| err.to_string())?
                        .is_some();
                    if exists {
                        continue;
                    }
                }

                let row = stmt_hl
                    .query_row(params![&hl_id], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, Option<i64>>(4)?,
                            r.get::<_, String>(5)?,
                            r.get::<_, String>(6)?,
                        ))
                    })
                    .optional()
                    .map_err(|err| err.to_string())?;

                let Some((hid, item_id, quote_text, note_md, page_number, color, item_title)) = row
                else {
                    continue;
                };

                let (raw_front, raw_back) = build_bulk_card_content(
                    &card_type,
                    &quote_text,
                    &note_md,
                    &item_title,
                    page_number,
                );
                let front = clean_bounded_text(raw_front.trim(), MAX_TEXT_FIELD_LEN);
                if front.is_empty() {
                    continue;
                }
                let back = clean_bounded_text(raw_back.trim(), MAX_TEXT_FIELD_LEN);
                let source_quote = clean_bounded_text(quote_text.trim(), MAX_TEXT_FIELD_LEN);

                let card_id = uuid::Uuid::new_v4().to_string();
                stmt_insert
                    .execute(params![
                        card_id,
                        hid,
                        item_id,
                        card_type,
                        front,
                        back,
                        source_quote,
                        page_number,
                        color,
                        due_date,
                        DEFAULT_EASE_FACTOR,
                        now
                    ])
                    .map_err(|err| err.to_string())?;
                created_ids.push(card_id);
            }
        }

        let mut created_cards = Vec::with_capacity(created_ids.len());
        for card_id in &created_ids {
            if let Some(card) = get_flashcard_with_item_sync(&tx, card_id)? {
                created_cards.push(card);
            }
        }

        tx.commit()
            .map_err(|err| format!("Error confirmando creación en lote de flashcards: {err}"))?;
        Ok(created_cards)
    })
    .await
    .map_err(|_| "Error interno en creación en lote de flashcards.".to_string())?
}

#[tauri::command]
pub async fn db_update_flashcard(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateFlashcardInput,
) -> Result<Option<FlashcardWithItem>, String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        let mut assignments = Vec::new();
        let mut values: Vec<Value> = Vec::new();

        if let Some(card_type) = patch.card_type {
            validate_flashcard_type(&card_type)?;
            values.push(Value::Text(card_type));
            assignments.push(format!("card_type = ?{}", values.len()));
        }
        if let Some(front) = patch.front_markdown {
            let trimmed = clean_bounded_text(front.trim(), MAX_TEXT_FIELD_LEN);
            if trimmed.is_empty() {
                return Err("El anverso de la flashcard no puede estar vacío.".to_string());
            }
            values.push(Value::Text(trimmed));
            assignments.push(format!("front_markdown = ?{}", values.len()));
        }
        if let Some(back) = patch.back_markdown {
            values.push(Value::Text(clean_bounded_text(
                back.trim(),
                MAX_TEXT_FIELD_LEN,
            )));
            assignments.push(format!("back_markdown = ?{}", values.len()));
        }
        if let Some(quote) = patch.source_quote {
            values.push(Value::Text(clean_bounded_text(
                quote.trim(),
                MAX_TEXT_FIELD_LEN,
            )));
            assignments.push(format!("source_quote = ?{}", values.len()));
        }
        if let Some(page_opt) = patch.page_number {
            match page_opt {
                Some(p) if p > 0 => values.push(Value::Integer(p)),
                Some(_) => return Err("El número de página debe ser positivo.".to_string()),
                None => values.push(Value::Null),
            }
            assignments.push(format!("page_number = ?{}", values.len()));
        }
        if let Some(color_opt) = patch.highlight_color {
            match color_opt {
                Some(c) => {
                    validate_highlight_color(&c)?;
                    values.push(Value::Text(c));
                }
                None => values.push(Value::Null),
            }
            assignments.push(format!("highlight_color = ?{}", values.len()));
        }
        if let Some(is_suspended) = patch.is_suspended {
            values.push(Value::Integer(if is_suspended { 1 } else { 0 }));
            assignments.push(format!("is_suspended = ?{}", values.len()));
        }

        let conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;

        if assignments.is_empty() {
            return get_flashcard_with_item_sync(&conn, &id);
        }

        let now = utc_now_iso();
        values.push(Value::Text(now));
        assignments.push(format!("updated_at = ?{}", values.len()));
        values.push(Value::Text(id.clone()));

        let sql = format!(
            "UPDATE flashcards SET {} WHERE id = ?{}",
            assignments.join(", "),
            values.len()
        );
        let changed = conn
            .prepare_cached(&sql)
            .map_err(|err| err.to_string())?
            .execute(params_from_iter(values.iter()))
            .map_err(|err| err.to_string())?;

        if changed == 0 {
            Ok(None)
        } else {
            get_flashcard_with_item_sync(&conn, &id)
        }
    })
    .await
    .map_err(|_| "Error interno al actualizar flashcard.".to_string())?
}

#[tauri::command]
pub async fn db_reset_flashcard_progress(
    state: tauri::State<'_, DbState>,
    id: String,
    local_date: String,
) -> Result<Option<FlashcardWithItem>, String> {
    validate_iso_date_key(&local_date)?;
    state
        .with_conn(move |conn| {
            let now = utc_now_iso();
            let changed = conn
                .prepare_cached(
                    "UPDATE flashcards
                     SET state = 'new',
                         due_date = ?1,
                         interval_days = 0,
                         ease_factor = ?2,
                         repetitions = 0,
                         lapses = 0,
                         last_reviewed_at = NULL,
                         updated_at = ?3
                     WHERE id = ?4",
                )
                .map_err(|err| err.to_string())?
                .execute(params![local_date, DEFAULT_EASE_FACTOR, now, id])
                .map_err(|err| err.to_string())?;

            if changed == 0 {
                Ok(None)
            } else {
                get_flashcard_with_item_sync(conn, &id)
            }
        })
        .await
}

#[tauri::command]
pub async fn db_delete_flashcard(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<(), String> {
    state
        .with_conn(move |conn| {
            conn.prepare_cached("DELETE FROM flashcards WHERE id = ?1")
                .map_err(|err| err.to_string())?
                .execute(params![id])
                .map_err(|err| err.to_string())?;
            Ok(())
        })
        .await
}

fn review_flashcard(
    conn: &mut Connection,
    input: ReviewFlashcardInput,
) -> Result<ReviewFlashcardResult, String> {
    validate_iso_date_key(&input.local_date)?;
    if !(1..=4).contains(&input.rating) {
        return Err("Calificación de repaso inválida (debe ser entre 1 y 4).".to_string());
    }
    let duration_ms = input.review_duration_ms.unwrap_or(0).clamp(0, 3_600_000);

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| format!("Error iniciando transacción de repaso: {err}"))?;

    let current_row = {
        let mut stmt = tx
            .prepare_cached(
                "SELECT state, repetitions, interval_days, ease_factor, lapses
                 FROM flashcards
                 WHERE id = ?1
                 LIMIT 1",
            )
            .map_err(|err| err.to_string())?;
        stmt.query_row(params![&input.id], |r| {
            Ok(SrsCardState {
                state: r.get(0)?,
                repetitions: r.get(1)?,
                interval_days: r.get(2)?,
                ease_factor: r.get(3)?,
                lapses: r.get(4)?,
            })
        })
        .optional()
        .map_err(|err| err.to_string())?
    };

    let Some(current_state) = current_row else {
        return Err("La flashcard seleccionada no existe.".to_string());
    };

    let outcome = compute_sm2_review(&current_state, input.rating, &input.local_date)?;
    let now = utc_now_iso();
    let review_id = uuid::Uuid::new_v4().to_string();

    tx.prepare_cached(
        "UPDATE flashcards
         SET state = ?1,
             due_date = ?2,
             interval_days = ?3,
             ease_factor = ?4,
             repetitions = ?5,
             lapses = ?6,
             last_reviewed_at = ?7,
             updated_at = ?7
         WHERE id = ?8",
    )
    .map_err(|err| err.to_string())?
    .execute(params![
        outcome.next_state,
        outcome.next_due_date,
        outcome.next_interval_days,
        outcome.next_ease_factor,
        outcome.next_repetitions,
        outcome.next_lapses,
        now,
        input.id
    ])
    .map_err(|err| err.to_string())?;

    tx.prepare_cached(
        "INSERT INTO flashcard_reviews (
            id, flashcard_id, rating, prev_interval_days, next_interval_days,
            prev_ease_factor, next_ease_factor, review_duration_ms, local_date, reviewed_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )
    .map_err(|err| err.to_string())?
    .execute(params![
        review_id,
        input.id,
        input.rating,
        current_state.interval_days,
        outcome.next_interval_days,
        current_state.ease_factor,
        outcome.next_ease_factor,
        duration_ms,
        input.local_date,
        now
    ])
    .map_err(|err| err.to_string())?;

    let card = get_flashcard_with_item_sync(&tx, &input.id)?
        .ok_or_else(|| "No se pudo cargar la flashcard actualizada.".to_string())?;

    tx.commit()
        .map_err(|err| format!("Error confirmando repaso de flashcard: {err}"))?;

    Ok(ReviewFlashcardResult {
        card,
        review_id,
        next_interval_days: outcome.next_interval_days,
        next_due_date: outcome.next_due_date,
    })
}

#[tauri::command]
pub async fn db_review_flashcard(
    state: tauri::State<'_, DbState>,
    input: ReviewFlashcardInput,
) -> Result<ReviewFlashcardResult, String> {
    state
        .with_conn(move |conn| review_flashcard(conn, input))
        .await
}

#[tauri::command]
pub async fn db_get_flashcard_stats(
    state: tauri::State<'_, DbState>,
    local_date: String,
) -> Result<FlashcardStatsSummary, String> {
    validate_iso_date_key(&local_date)?;
    let tomorrow = add_days_to_iso_date(&local_date, 1)?;
    let cutoff_30d = add_days_to_iso_date(&local_date, -29)?;

    state
        .with_conn(move |conn| {
            let (
                total_cards,
                due_today,
                new_cards,
                learning_cards,
                mature_cards,
                suspended_cards,
                due_tomorrow,
            ) = conn
                .prepare_cached(
                    "SELECT
                        COUNT(*),
                        COALESCE(SUM(CASE WHEN is_suspended = 0 AND due_date <= ?1 THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN is_suspended = 0 AND state = 'new' THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN is_suspended = 0 AND state IN ('learning', 'relearning') THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN is_suspended = 0 AND state = 'review' AND interval_days >= 21 THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN is_suspended = 1 THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN is_suspended = 0 AND due_date = ?2 THEN 1 ELSE 0 END), 0)
                     FROM flashcards",
                )
                .map_err(|err| err.to_string())?
                .query_row(params![local_date, tomorrow], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, i64>(6)?,
                    ))
                })
                .map_err(|err| err.to_string())?;

            let reviewed_today: i64 = conn
                .prepare_cached("SELECT COUNT(*) FROM flashcard_reviews WHERE local_date = ?1")
                .map_err(|err| err.to_string())?
                .query_row(params![local_date], |r| r.get(0))
                .map_err(|err| err.to_string())?;

            let (total_30d, passed_30d): (i64, i64) = conn
                .prepare_cached(
                    "SELECT
                        COUNT(*),
                        COALESCE(SUM(CASE WHEN rating >= 2 THEN 1 ELSE 0 END), 0)
                     FROM flashcard_reviews
                     WHERE local_date >= ?1 AND local_date <= ?2",
                )
                .map_err(|err| err.to_string())?
                .query_row(params![cutoff_30d, local_date], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|err| err.to_string())?;

            let retention_rate_30d = if total_30d > 0 {
                ((passed_30d as f64 / total_30d as f64) * 1000.0).round() / 10.0
            } else {
                0.0
            };

            let review_dates: Vec<String> = {
                let mut stmt = conn
                    .prepare_cached(
                        "SELECT DISTINCT local_date
                         FROM flashcard_reviews
                         ORDER BY local_date DESC
                         LIMIT 1000",
                    )
                    .map_err(|err| err.to_string())?;
                let rows = stmt
                    .query_map([], |r| r.get::<_, String>(0))
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };

            let review_streak_days = compute_review_streak(&review_dates, &local_date);

            Ok(FlashcardStatsSummary {
                total_cards,
                due_today,
                new_cards,
                learning_cards,
                mature_cards,
                suspended_cards,
                reviewed_today,
                retention_rate_30d,
                review_streak_days,
                due_tomorrow,
            })
        })
        .await
}

// ============================================================================
// Book Full-Text Content Indexing & Search Commands
// ============================================================================

struct PreparedBookContentIndex {
    item_id: String,
    final_status: String,
    section_count: i64,
    word_count: i64,
    error_message: String,
    cleaned_sections: Vec<(i64, String, String)>,
}

fn prepare_book_content_index(
    input: ReplaceBookContentInput,
) -> Result<PreparedBookContentIndex, String> {
    validate_item_id(&input.item_id)?;
    let requested_status =
        validate_book_index_status(input.status.as_deref().unwrap_or("indexed"))?.to_string();
    if input.sections.len() > MAX_BOOK_CONTENT_SECTIONS {
        return Err(format!(
            "El libro supera el límite máximo de secciones indexables ({MAX_BOOK_CONTENT_SECTIONS})."
        ));
    }

    let error_message =
        clean_bounded_text(input.error_message.as_deref().unwrap_or("").trim(), 512);

    let mut seen_pages: HashSet<i64> = HashSet::with_capacity(input.sections.len());
    let mut cleaned_sections: Vec<(i64, String, String)> = Vec::with_capacity(input.sections.len());
    let mut total_bytes: usize = 0;
    let mut word_count: i64 = 0;

    if requested_status != "error" && requested_status != "pending" {
        for sec in input.sections {
            if sec.page_number <= 0 || !seen_pages.insert(sec.page_number) {
                continue;
            }
            let title_raw = sec.section_title.unwrap_or_default();
            let title = clean_book_content_text(title_raw.trim(), 256)
                .trim()
                .to_string();
            let cleaned_body =
                clean_book_content_text(&sec.content, MAX_BOOK_CONTENT_SECTION_CHARS);
            let body = cleaned_body.trim();
            if body.is_empty() {
                continue;
            }
            let section_bytes = title.len() + body.len();
            if total_bytes.saturating_add(section_bytes) > MAX_BOOK_CONTENT_TOTAL_BYTES {
                break;
            }
            total_bytes += section_bytes;
            word_count += body.split_whitespace().count() as i64;
            cleaned_sections.push((sec.page_number, title, body.to_string()));
        }
    }

    let final_status = if requested_status == "indexed" && cleaned_sections.is_empty() {
        "empty".to_string()
    } else {
        requested_status
    };
    let section_count = cleaned_sections.len() as i64;

    Ok(PreparedBookContentIndex {
        item_id: input.item_id,
        final_status,
        section_count,
        word_count,
        error_message,
        cleaned_sections,
    })
}

fn apply_prepared_book_content_index(
    conn: &mut Connection,
    prepared: PreparedBookContentIndex,
) -> Result<BookIndexStatus, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| format!("Error iniciando transacción de indexación: {err}"))?;

    let item_exists: bool = {
        let mut stmt = tx
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE id = ?1)")
            .map_err(|err| err.to_string())?;
        stmt.query_row(params![&prepared.item_id], |r| r.get::<_, i64>(0))
            .map(|v| v != 0)
            .map_err(|err| err.to_string())?
    };
    if !item_exists {
        return Err("El recurso ya no existe en la biblioteca.".to_string());
    }

    tx.prepare_cached("DELETE FROM book_content_sections WHERE item_id = ?1")
        .map_err(|err| err.to_string())?
        .execute(params![&prepared.item_id])
        .map_err(|err| format!("Error limpiando secciones anteriores: {err}"))?;

    if !prepared.cleaned_sections.is_empty() {
        let mut stmt_insert = tx
            .prepare_cached(
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content)
                 VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(|err| err.to_string())?;
        for (page_number, section_title, content) in &prepared.cleaned_sections {
            stmt_insert
                .execute(params![
                    &prepared.item_id,
                    page_number,
                    section_title,
                    content
                ])
                .map_err(|err| format!("Error guardando sección indexada: {err}"))?;
        }
    }

    let indexed_at = utc_now_iso();
    tx.prepare_cached(
        "INSERT INTO book_index_status (
            item_id, status, section_count, word_count, error_message, indexed_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(item_id) DO UPDATE SET
            status = excluded.status,
            section_count = excluded.section_count,
            word_count = excluded.word_count,
            error_message = excluded.error_message,
            indexed_at = excluded.indexed_at",
    )
    .map_err(|err| err.to_string())?
    .execute(params![
        &prepared.item_id,
        &prepared.final_status,
        prepared.section_count,
        prepared.word_count,
        &prepared.error_message,
        &indexed_at
    ])
    .map_err(|err| format!("Error actualizando estado de indexación: {err}"))?;

    tx.commit()
        .map_err(|err| format!("Error confirmando índice del libro: {err}"))?;

    Ok(BookIndexStatus {
        item_id: prepared.item_id,
        status: prepared.final_status,
        section_count: prepared.section_count,
        word_count: prepared.word_count,
        error_message: prepared.error_message,
        indexed_at,
    })
}

#[cfg(test)]
fn replace_book_content_index(
    conn: &mut Connection,
    input: ReplaceBookContentInput,
) -> Result<BookIndexStatus, String> {
    let prepared = prepare_book_content_index(input)?;
    apply_prepared_book_content_index(conn, prepared)
}

#[tauri::command]
pub async fn db_replace_book_content_index(
    state: tauri::State<'_, DbState>,
    input: ReplaceBookContentInput,
) -> Result<BookIndexStatus, String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        // Prepare and sanitize section text BEFORE locking DB mutex.
        let prepared = prepare_book_content_index(input)?;
        let mut conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;
        apply_prepared_book_content_index(&mut conn, prepared)
    })
    .await
    .map_err(|_| "Error interno actualizando índice full-text.".to_string())?
}

#[tauri::command]
pub async fn db_search_book_content_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    item_id: Option<String>,
    file_format: Option<String>,
    item_type: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<BookContentSearchResponse, String> {
    let match_expr = sanitize_fts_query(&query);
    if match_expr.is_empty() {
        return Ok(BookContentSearchResponse {
            hits: Vec::new(),
            total_hits: 0,
            matched_books: 0,
        });
    }

    let filter_item_id = match item_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(iid) => {
            validate_item_id(iid)?;
            Some(iid.to_string())
        }
        None => None,
    };
    let filter_format = match file_format
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(fmt) => {
            validate_file_format(fmt)?;
            Some(fmt.to_string())
        }
        None => None,
    };
    let filter_type = match item_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(t) => {
            validate_item_type(t)?;
            Some(t.to_string())
        }
        None => None,
    };

    let safe_limit = clamp_limit(limit, 50, 200);
    let safe_offset = offset.unwrap_or(0).clamp(0, 10_000);

    state
        .with_conn(move |conn| {
            let mut clauses: Vec<String> = vec!["book_content_fts MATCH ?1".to_string()];
            let mut values: Vec<Value> = vec![Value::Text(match_expr)];

            if let Some(iid) = filter_item_id {
                values.push(Value::Text(iid));
                clauses.push(format!("s.item_id = ?{}", values.len()));
            }
            if let Some(fmt) = filter_format {
                values.push(Value::Text(fmt));
                clauses.push(format!("i.file_format = ?{}", values.len()));
            }
            if let Some(itype) = filter_type {
                values.push(Value::Text(itype));
                clauses.push(format!("i.type = ?{}", values.len()));
            }

            let where_sql = clauses.join(" AND ");
            let (total_hits, matched_books): (i64, i64) = {
                let count_sql = format!(
                    "SELECT COUNT(*), COUNT(DISTINCT s.item_id)
                     FROM book_content_fts
                     INNER JOIN book_content_sections s ON s.id = book_content_fts.rowid
                     INNER JOIN items i ON i.id = s.item_id
                     WHERE {where_sql}"
                );
                let mut stmt = conn
                    .prepare_cached(&count_sql)
                    .map_err(|err| format!("Error contando coincidencias FTS5: {err}"))?;
                stmt.query_row(params_from_iter(values.iter()), |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|err| format!("Error contando coincidencias FTS5: {err}"))?
            };

            if total_hits == 0 {
                return Ok(BookContentSearchResponse {
                    hits: Vec::new(),
                    total_hits: 0,
                    matched_books: 0,
                });
            }

            values.push(Value::Integer(safe_limit));
            let lim_param = values.len();
            values.push(Value::Integer(safe_offset));
            let off_param = values.len();

            let sql = format!(
                "SELECT s.id, s.item_id, i.title, i.author, i.type, i.file_format,
                        i.file_path, i.cover_path, s.page_number, s.section_title,
                        snippet(book_content_fts, -1, char(57344), char(57345), '…', 28),
                        bm25(book_content_fts, 2.0, 1.0) AS rank
                 FROM book_content_fts
                 INNER JOIN book_content_sections s ON s.id = book_content_fts.rowid
                 INNER JOIN items i ON i.id = s.item_id
                 WHERE {where_sql}
                 ORDER BY rank ASC, i.title ASC, s.page_number ASC
                 LIMIT ?{lim_param} OFFSET ?{off_param}"
            );
            let mut stmt = conn
                .prepare_cached(&sql)
                .map_err(|err| format!("Error preparando búsqueda de contenido FTS5: {err}"))?;
            let hits = stmt
                .query_map(params_from_iter(values.iter()), |r| {
                    Ok(BookContentSearchHit {
                        section_id: r.get(0)?,
                        item_id: r.get(1)?,
                        item_title: r.get(2)?,
                        item_author: r.get(3)?,
                        item_type: r.get(4)?,
                        item_file_format: r.get(5)?,
                        item_file_path: r.get(6)?,
                        item_cover_path: r.get(7)?,
                        page_number: r.get(8)?,
                        section_title: r.get(9)?,
                        snippet: r.get(10)?,
                        rank: r.get(11)?,
                    })
                })
                .map_err(|err| format!("Error ejecutando búsqueda de contenido FTS5: {err}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;

            Ok(BookContentSearchResponse {
                hits,
                total_hits,
                matched_books,
            })
        })
        .await
}

#[tauri::command]
pub async fn db_get_book_index_summary(
    state: tauri::State<'_, DbState>,
) -> Result<BookIndexSummary, String> {
    state
        .with_conn(|conn| {
            let (total_local_books, indexed_books, empty_books, error_books, pending_books): (
                i64,
                i64,
                i64,
                i64,
                i64,
            ) = {
                let mut stmt = conn
                    .prepare_cached(
                        "SELECT
                            COUNT(*),
                            COALESCE(SUM(CASE WHEN bis.status = 'indexed' THEN 1 ELSE 0 END), 0),
                            COALESCE(SUM(CASE WHEN bis.status = 'empty' THEN 1 ELSE 0 END), 0),
                            COALESCE(SUM(CASE WHEN bis.status = 'error' THEN 1 ELSE 0 END), 0),
                            COALESCE(SUM(CASE WHEN bis.status IS NULL OR bis.status = 'pending' THEN 1 ELSE 0 END), 0)
                         FROM items i
                         LEFT JOIN book_index_status bis ON bis.item_id = i.id
                         WHERE i.file_path GLOB 'books/*'",
                    )
                    .map_err(|err| err.to_string())?;
                stmt.query_row([], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                })
                .map_err(|err| err.to_string())?
            };

            let (indexed_sample_books, total_sections, total_words): (i64, i64, i64) = {
                let mut stmt = conn
                    .prepare_cached(
                        "SELECT
                            COALESCE(SUM(CASE WHEN i.file_path GLOB 'sample/*' AND bis.status = 'indexed' THEN 1 ELSE 0 END), 0),
                            COALESCE(SUM(bis.section_count), 0),
                            COALESCE(SUM(bis.word_count), 0)
                         FROM book_index_status bis
                         INNER JOIN items i ON i.id = bis.item_id",
                    )
                    .map_err(|err| err.to_string())?;
                stmt.query_row([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                    .map_err(|err| err.to_string())?
            };

            Ok(BookIndexSummary {
                total_local_books,
                indexed_books,
                empty_books,
                error_books,
                pending_books,
                indexed_sample_books,
                total_sections,
                total_words,
            })
        })
        .await
}

#[tauri::command]
pub async fn db_get_item_index_status(
    state: tauri::State<'_, DbState>,
    item_id: String,
) -> Result<Option<BookIndexStatus>, String> {
    validate_item_id(&item_id)?;
    state
        .with_conn(move |conn| {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT item_id, status, section_count, word_count, error_message, indexed_at
                     FROM book_index_status
                     WHERE item_id = ?1
                     LIMIT 1",
                )
                .map_err(|err| err.to_string())?;
            stmt.query_row(params![item_id], |r| {
                Ok(BookIndexStatus {
                    item_id: r.get(0)?,
                    status: r.get(1)?,
                    section_count: r.get(2)?,
                    word_count: r.get(3)?,
                    error_message: r.get(4)?,
                    indexed_at: r.get(5)?,
                })
            })
            .optional()
            .map_err(|err| err.to_string())
        })
        .await
}

#[tauri::command]
pub async fn db_list_unindexed_local_books(
    state: tauri::State<'_, DbState>,
    include_errors: Option<bool>,
    include_all: Option<bool>,
    limit: Option<i64>,
) -> Result<Vec<UnindexedBookCandidate>, String> {
    let safe_limit = clamp_limit(limit, 500, 2_000);
    let mode = if include_all.unwrap_or(false) {
        "all"
    } else if include_errors.unwrap_or(false) {
        "pending_or_error"
    } else {
        "pending"
    };

    state
        .with_conn(move |conn| {
            let where_clause = match mode {
                "all" => "i.file_path GLOB 'books/*'",
                "pending_or_error" => {
                    "i.file_path GLOB 'books/*' AND (bis.item_id IS NULL OR bis.status IN ('pending', 'error'))"
                }
                _ => "i.file_path GLOB 'books/*' AND (bis.item_id IS NULL OR bis.status = 'pending')",
            };
            let sql = format!(
                "SELECT i.id, i.title, i.file_path, i.file_format, i.file_size
                 FROM items i
                 LEFT JOIN book_index_status bis ON bis.item_id = i.id
                 WHERE {where_clause}
                 ORDER BY COALESCE(i.last_opened_at, i.created_at) DESC
                 LIMIT ?1"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map(params![safe_limit], |r| {
                    Ok(UnindexedBookCandidate {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        file_path: r.get(2)?,
                        file_format: r.get(3)?,
                        file_size: r.get(4)?,
                    })
                })
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            Ok(rows)
        })
        .await
}

#[tauri::command]
pub async fn db_clear_book_content_index(
    state: tauri::State<'_, DbState>,
    item_id: Option<String>,
) -> Result<(), String> {
    let validated_id = match item_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(iid) => {
            validate_item_id(iid)?;
            Some(iid.to_string())
        }
        None => None,
    };

    state
        .with_conn(move |conn| {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| format!("Error iniciando limpieza del índice: {err}"))?;
            if let Some(ref iid) = validated_id {
                tx.prepare_cached("DELETE FROM book_content_sections WHERE item_id = ?1")
                    .map_err(|err| err.to_string())?
                    .execute(params![iid])
                    .map_err(|err| err.to_string())?;
                tx.prepare_cached("DELETE FROM book_index_status WHERE item_id = ?1")
                    .map_err(|err| err.to_string())?
                    .execute(params![iid])
                    .map_err(|err| err.to_string())?;
            } else {
                tx.prepare_cached("DELETE FROM book_content_sections")
                    .map_err(|err| err.to_string())?
                    .execute([])
                    .map_err(|err| err.to_string())?;
                tx.prepare_cached("DELETE FROM book_index_status")
                    .map_err(|err| err.to_string())?
                    .execute([])
                    .map_err(|err| err.to_string())?;
            }
            tx.commit()
                .map_err(|err| format!("Error confirmando limpieza del índice: {err}"))
        })
        .await
}

// ============================================================================
// Study Session & Stats Commands
// ============================================================================

fn insert_study_session(
    conn: &Connection,
    input: CreateStudySessionInput,
) -> Result<StudySession, String> {
    validate_pomodoro_phase(&input.phase)?;
    if !input.planned_seconds.is_finite()
        || !input.duration_seconds.is_finite()
        || !input.local_hour.is_finite()
    {
        return Err("Valores numéricos de sesión Pomodoro inválidos.".to_string());
    }
    validate_iso_date_key(&input.local_date)?;

    let planned_seconds = (input.planned_seconds.round() as i64).clamp(1, 86400);
    let duration_seconds = (input.duration_seconds.round() as i64).clamp(1, 86400);
    let local_hour = (input.local_hour.floor() as i64).clamp(0, 23);
    let completed = if input.completed { 1i64 } else { 0i64 };
    let started_at = clean_bounded_text(input.started_at.trim(), 64);
    let ended_at = clean_bounded_text(input.ended_at.trim(), 64);

    let mut resolved_item_id = input
        .item_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| clean_bounded_text(s, 80));

    if let Some(iid) = resolved_item_id.take() {
        let exists = conn
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE id = ?1)")
            .map_err(|err| format!("Error validando libro de sesión Pomodoro: {err}"))?
            .query_row(params![&iid], |r| r.get::<_, i64>(0))
            .map(|v| v != 0)
            .map_err(|err| format!("Error validando libro de sesión Pomodoro: {err}"))?;
        if exists {
            resolved_item_id = Some(iid);
        }
    }

    let id = uuid::Uuid::new_v4().to_string();
    let sql = format!(
        "INSERT INTO study_sessions (
            id, item_id, phase, planned_seconds, duration_seconds, completed,
            started_at, ended_at, local_date, local_hour
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         RETURNING {STUDY_SESSION_COLUMNS}"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| format!("Error preparando sesión Pomodoro: {err}"))?;
    stmt.query_row(
        params![
            id,
            resolved_item_id,
            input.phase,
            planned_seconds,
            duration_seconds,
            completed,
            started_at,
            ended_at,
            input.local_date,
            local_hour,
        ],
        map_study_session,
    )
    .map_err(|err| format!("Error guardando sesión Pomodoro: {err}"))
}

#[tauri::command]
pub async fn db_create_study_session(
    state: tauri::State<'_, DbState>,
    input: CreateStudySessionInput,
) -> Result<StudySession, String> {
    state
        .with_conn(move |conn| insert_study_session(conn, input))
        .await
}

fn list_pomodoro_book_options(conn: &Connection) -> Result<Vec<PomodoroBookOption>, String> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT id, title, author, status
             FROM items
             ORDER BY CASE WHEN status = 'reading' THEN 0 ELSE 1 END,
                      COALESCE(last_opened_at, updated_at) DESC",
        )
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PomodoroBookOption {
                id: r.get(0)?,
                title: r.get(1)?,
                author: r.get(2)?,
                status: r.get(3)?,
            })
        })
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn db_list_pomodoro_book_options(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<PomodoroBookOption>, String> {
    state
        .with_conn(|conn| list_pomodoro_book_options(conn))
        .await
}

#[tauri::command]
pub async fn db_list_focus_sessions(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<StudySessionWithItem>, String> {
    state
        .with_conn(|conn| {
            let sql = format!(
                "SELECT {STUDY_SESSION_WITH_ITEM_COLUMNS}
                 FROM study_sessions s
                 LEFT JOIN items i ON i.id = s.item_id
                 WHERE s.phase = 'focus'
                 ORDER BY s.started_at ASC"
            );
            let mut stmt = conn.prepare_cached(&sql).map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(StudySessionWithItem {
                        session: map_study_session(r)?,
                        item_title: r.get(11)?,
                        item_author: r.get(12)?,
                    })
                })
                .map_err(|err| err.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| err.to_string())?;
            Ok(rows)
        })
        .await
}

#[tauri::command]
pub async fn db_get_reading_stats_raw(
    state: tauri::State<'_, DbState>,
) -> Result<ReadingStatsRawPayload, String> {
    state
        .with_conn(|conn| {
            let items: Vec<LibraryItem> = {
                let mut stmt_items = conn
                    .prepare_cached(
                        "SELECT id, title, author, type, status, file_path, cover_path, file_format,
                                file_hash, file_size, page_count, current_page, is_favorite,
                                '' AS notes, last_opened_at, created_at, updated_at
                         FROM items",
                    )
                    .map_err(|err| err.to_string())?;
                let rows = stmt_items
                    .query_map([], map_library_item)
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };

            let top_shelves: Vec<ShelfProgressRow> = {
                let mut stmt_shelves = conn
                    .prepare_cached(
                        "SELECT s.id, s.name, COUNT(*) AS total_count,
                                SUM(CASE WHEN i.status = 'finished' THEN 1 ELSE 0 END) AS finished_count
                         FROM shelves s
                         INNER JOIN item_shelves ishf ON ishf.shelf_id = s.id
                         INNER JOIN items i ON i.id = ishf.item_id
                         GROUP BY s.id
                         ORDER BY total_count DESC, s.name COLLATE NOCASE ASC
                         LIMIT 6",
                    )
                    .map_err(|err| err.to_string())?;
                let rows = stmt_shelves
                    .query_map([], |r| {
                        Ok(ShelfProgressRow {
                            id: r.get(0)?,
                            name: r.get(1)?,
                            total_count: r.get(2)?,
                            finished_count: r.get(3)?,
                        })
                    })
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };

            let highlight_count: i64 = conn
                .prepare_cached("SELECT COUNT(*) FROM highlights")
                .map_err(|err| err.to_string())?
                .query_row([], |r| r.get(0))
                .map_err(|err| err.to_string())?;

            Ok(ReadingStatsRawPayload {
                items,
                top_shelves,
                highlight_count,
                highlight_created_at: Vec::new(),
            })
        })
        .await
}

#[tauri::command]
pub async fn db_get_activity_stats_raw(
    state: tauri::State<'_, DbState>,
    since_iso: Option<String>,
) -> Result<ActivityStatsRawPayload, String> {
    let cutoff = since_iso.unwrap_or_else(|| "1970-01-01T00:00:00.000Z".to_string());

    state
        .with_conn(move |conn| {
            let items: Vec<ActivityItemRow> = {
                let mut stmt_items = conn
                    .prepare_cached(
                        "SELECT status, created_at, updated_at FROM items
                         WHERE created_at >= ?1 OR (status = 'finished' AND updated_at >= ?1)",
                    )
                    .map_err(|err| err.to_string())?;
                let rows = stmt_items
                    .query_map(params![&cutoff], |r| {
                        Ok(ActivityItemRow {
                            status: r.get(0)?,
                            created_at: r.get(1)?,
                            updated_at: r.get(2)?,
                        })
                    })
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };

            let highlight_created_at: Vec<String> = {
                let mut stmt_hl = conn
                    .prepare_cached("SELECT created_at FROM highlights WHERE created_at >= ?1")
                    .map_err(|err| err.to_string())?;
                let rows = stmt_hl
                    .query_map(params![&cutoff], |r| r.get::<_, String>(0))
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };

            let note_created_at: Vec<String> = {
                let mut stmt_notes = conn
                    .prepare_cached("SELECT created_at FROM notes WHERE created_at >= ?1")
                    .map_err(|err| err.to_string())?;
                let rows = stmt_notes
                    .query_map(params![&cutoff], |r| r.get::<_, String>(0))
                    .map_err(|err| err.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|err| err.to_string())?
            };

            Ok(ActivityStatsRawPayload {
                items,
                highlight_created_at,
                note_created_at,
            })
        })
        .await
}

// ============================================================================
// Atomic Sample Seeding & Clearing Commands
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
pub struct SeedSampleItemPayload {
    pub slug: String,
    pub title: String,
    pub author: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub status: String,
    pub file_format: String,
    pub page_count: i64,
    pub current_page: i64,
    pub notes: String,
    pub opened_at: Option<String>,
    pub shelves: Vec<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SeedSampleHighlightPayload {
    pub item_slug: String,
    pub quote_text: String,
    pub note_markdown: String,
    pub page_number: i64,
    pub color: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SeedSampleShelfPayload {
    pub key: String,
    pub name: String,
    pub parent_key: Option<String>,
    pub category: String,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SeedSampleTagPayload {
    pub key: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SeedSampleFlashcardPayload {
    pub item_slug: String,
    pub highlight_index: Option<usize>,
    pub card_type: String,
    pub front_markdown: String,
    pub back_markdown: String,
    pub source_quote: String,
    pub page_number: Option<i64>,
    pub highlight_color: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SeedSampleContentSectionPayload {
    pub item_slug: String,
    pub page_number: i64,
    pub section_title: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SeedSampleLibraryPayload {
    pub shelves: Vec<SeedSampleShelfPayload>,
    pub tags: Vec<SeedSampleTagPayload>,
    pub items: Vec<SeedSampleItemPayload>,
    pub highlights: Vec<SeedSampleHighlightPayload>,
    #[serde(default)]
    pub flashcards: Vec<SeedSampleFlashcardPayload>,
    #[serde(default)]
    pub content_sections: Vec<SeedSampleContentSectionPayload>,
    #[serde(default)]
    pub local_date: Option<String>,
}

/// Atomically and idempotently seeds the sample library inside a single `BEGIN IMMEDIATE` transaction.
#[tauri::command]
pub async fn db_seed_sample_library(
    state: tauri::State<'_, DbState>,
    payload: SeedSampleLibraryPayload,
) -> Result<(), String> {
    let conn_arc = state.conn_arc();
    tauri::async_runtime::spawn_blocking(move || {
        // Validate payload inputs BEFORE locking DB mutex.
        for shelf in &payload.shelves {
            validate_shelf_category(&shelf.category)?;
        }
        for tag in &payload.tags {
            validate_hex_color(&tag.color)?;
        }
        let mut item_paths = Vec::with_capacity(payload.items.len());
        for spec in &payload.items {
            validate_item_type(&spec.item_type)?;
            validate_item_status(&spec.status)?;
            validate_file_format(&spec.file_format)?;
            let file_path = format!("sample/{}.{}", spec.slug, spec.file_format);
            validate_item_file_path(&file_path)?;
            item_paths.push(file_path);
        }
        for hl in &payload.highlights {
            validate_highlight_color(&hl.color)?;
        }
        for fc in &payload.flashcards {
            validate_flashcard_type(&fc.card_type)?;
            if let Some(p) = fc.page_number {
                if p <= 0 {
                    return Err(
                        "El número de página de la flashcard de ejemplo debe ser positivo."
                            .to_string(),
                    );
                }
            }
            if let Some(ref c) = fc.highlight_color {
                validate_highlight_color(c)?;
            }
        }
        for sec in &payload.content_sections {
            if sec.page_number <= 0 {
                return Err(
                    "El número de página de la sección de ejemplo debe ser positivo.".to_string(),
                );
            }
            if sec.content.trim().is_empty() {
                return Err(
                    "El contenido de la sección de ejemplo no puede estar vacío.".to_string(),
                );
            }
        }
        if let Some(ref d) = payload.local_date {
            validate_iso_date_key(d)?;
        }

        let mut conn = conn_arc
            .lock()
            .map_err(|_| "Error de concurrencia en base de datos.".to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| format!("Error iniciando transacción de colección de ejemplo: {err}"))?;

        let has_samples: bool = {
            let mut stmt = tx
                .prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE file_path GLOB 'sample/*')")
                .map_err(|err| format!("Error verificando colección de ejemplo: {err}"))?;
            stmt.query_row([], |r| r.get::<_, i64>(0))
                .map(|v| v != 0)
                .map_err(|err| format!("Error verificando colección de ejemplo: {err}"))?
        };
        if has_samples {
            return Ok(());
        }

        let now = utc_now_iso();
        let mut shelf_id_by_key: HashMap<String, String> = HashMap::new();

        {
            let mut stmt_find_child = tx
                .prepare_cached(
                    "SELECT id FROM shelves WHERE lower(name) = lower(?1) AND parent_id = ?2 LIMIT 1",
                )
                .map_err(|err| err.to_string())?;
            let mut stmt_find_root = tx
                .prepare_cached(
                    "SELECT id FROM shelves WHERE lower(name) = lower(?1) AND parent_id IS NULL LIMIT 1",
                )
                .map_err(|err| err.to_string())?;
            let mut stmt_insert_shelf = tx
                .prepare_cached(
                    "INSERT INTO shelves (id, name, parent_id, category, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )
                .map_err(|err| err.to_string())?;

            for shelf in &payload.shelves {
                let parent_id = shelf
                    .parent_key
                    .as_ref()
                    .and_then(|pk| shelf_id_by_key.get(pk))
                    .cloned();

                let existing_id: Option<String> = match &parent_id {
                    Some(pid) => stmt_find_child
                        .query_row(params![shelf.name, pid], |r| r.get(0))
                        .optional()
                        .map_err(|err| err.to_string())?,
                    None => stmt_find_root
                        .query_row(params![shelf.name], |r| r.get(0))
                        .optional()
                        .map_err(|err| err.to_string())?,
                };

                let resolved_id = match existing_id {
                    Some(id) => id,
                    None => {
                        let id = uuid::Uuid::new_v4().to_string();
                        stmt_insert_shelf
                            .execute(params![
                                id,
                                shelf.name,
                                parent_id,
                                shelf.category,
                                shelf.sort_order,
                                now,
                                now
                            ])
                            .map_err(|err| err.to_string())?;
                        id
                    }
                };
                shelf_id_by_key.insert(shelf.key.clone(), resolved_id);
            }
        }

        let mut tag_id_by_key: HashMap<String, String> = HashMap::new();
        {
            let mut stmt_find_tag = tx
                .prepare_cached("SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE LIMIT 1")
                .map_err(|err| err.to_string())?;
            let mut stmt_insert_tag = tx
                .prepare_cached(
                    "INSERT INTO tags (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(|err| err.to_string())?;

            for tag in &payload.tags {
                let existing_id: Option<String> = stmt_find_tag
                    .query_row(params![tag.name], |r| r.get(0))
                    .optional()
                    .map_err(|err| err.to_string())?;
                let resolved_id = match existing_id {
                    Some(id) => id,
                    None => {
                        let id = uuid::Uuid::new_v4().to_string();
                        stmt_insert_tag
                            .execute(params![id, tag.name, tag.color, now])
                            .map_err(|err| err.to_string())?;
                        id
                    }
                };
                tag_id_by_key.insert(tag.key.clone(), resolved_id);
            }
        }

        let mut item_id_by_slug: HashMap<String, String> = HashMap::new();
        {
            let mut stmt_insert_item = tx
                .prepare_cached(
                    "INSERT INTO items (
                        id, title, author, type, status, file_path, cover_path, file_format,
                        file_size, page_count, current_page, is_favorite, notes, last_opened_at,
                        created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, 0, ?8, ?9, 0, ?10, ?11, ?12, ?12)",
                )
                .map_err(|err| err.to_string())?;
            let mut stmt_link_shelf = tx
                .prepare_cached(
                    "INSERT INTO item_shelves (item_id, shelf_id) VALUES (?1, ?2)
                     ON CONFLICT(item_id, shelf_id) DO NOTHING",
                )
                .map_err(|err| err.to_string())?;
            let mut stmt_link_tag = tx
                .prepare_cached(
                    "INSERT INTO item_tags (item_id, tag_id) VALUES (?1, ?2)
                     ON CONFLICT(item_id, tag_id) DO NOTHING",
                )
                .map_err(|err| err.to_string())?;

            for (spec, file_path) in payload.items.iter().zip(item_paths.iter()) {
                let item_id = uuid::Uuid::new_v4().to_string();
                stmt_insert_item
                    .execute(params![
                        item_id,
                        spec.title,
                        spec.author,
                        spec.item_type,
                        spec.status,
                        file_path,
                        spec.file_format,
                        spec.page_count.max(0),
                        spec.current_page.max(0),
                        spec.notes,
                        spec.opened_at,
                        now,
                    ])
                    .map_err(|err| err.to_string())?;

                for sk in &spec.shelves {
                    if let Some(shelf_id) = shelf_id_by_key.get(sk) {
                        stmt_link_shelf
                            .execute(params![item_id, shelf_id])
                            .map_err(|err| err.to_string())?;
                    }
                }
                for tk in &spec.tags {
                    if let Some(tag_id) = tag_id_by_key.get(tk) {
                        stmt_link_tag
                            .execute(params![item_id, tag_id])
                            .map_err(|err| err.to_string())?;
                    }
                }
                item_id_by_slug.insert(spec.slug.clone(), item_id);
            }
        }

        let mut seeded_highlight_ids: Vec<Option<String>> =
            Vec::with_capacity(payload.highlights.len());
        {
            let mut stmt_insert_hl = tx
                .prepare_cached(
                    "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                )
                .map_err(|err| err.to_string())?;

            for hl in &payload.highlights {
                if let Some(item_id) = item_id_by_slug.get(&hl.item_slug) {
                    let hl_id = uuid::Uuid::new_v4().to_string();
                    stmt_insert_hl
                        .execute(params![
                            hl_id,
                            item_id,
                            hl.quote_text,
                            hl.note_markdown,
                            hl.page_number,
                            hl.color,
                            now
                        ])
                        .map_err(|err| err.to_string())?;
                    seeded_highlight_ids.push(Some(hl_id));
                } else {
                    seeded_highlight_ids.push(None);
                }
            }
        }

        if !payload.flashcards.is_empty() {
            let sample_due_date = match payload.local_date {
                Some(ref d) => d.clone(),
                None => tx
                    .query_row("SELECT date('now', 'localtime')", [], |r| r.get::<_, String>(0))
                    .map_err(|err| err.to_string())?,
            };
            let mut stmt_insert_fc = tx
                .prepare_cached(
                    "INSERT INTO flashcards (
                        id, highlight_id, item_id, card_type, front_markdown, back_markdown,
                        source_quote, page_number, highlight_color, state, due_date,
                        interval_days, ease_factor, repetitions, lapses, is_suspended,
                        last_reviewed_at, created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'new', ?10, 0, ?11, 0, 0, 0, NULL, ?12, ?12)",
                )
                .map_err(|err| err.to_string())?;

            for fc in &payload.flashcards {
                if let Some(item_id) = item_id_by_slug.get(&fc.item_slug) {
                    let highlight_id = fc
                        .highlight_index
                        .and_then(|idx| seeded_highlight_ids.get(idx))
                        .and_then(|opt| opt.as_ref())
                        .cloned();
                    let fc_id = uuid::Uuid::new_v4().to_string();
                    stmt_insert_fc
                        .execute(params![
                            fc_id,
                            highlight_id,
                            item_id,
                            fc.card_type,
                            fc.front_markdown,
                            fc.back_markdown,
                            fc.source_quote,
                            fc.page_number,
                            fc.highlight_color,
                            sample_due_date,
                            DEFAULT_EASE_FACTOR,
                            now
                        ])
                        .map_err(|err| err.to_string())?;
                }
            }
        }

        if !payload.content_sections.is_empty() {
            let mut stmt_insert_sec = tx
                .prepare_cached(
                    "INSERT INTO book_content_sections (item_id, page_number, section_title, content)
                     VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(|err| err.to_string())?;
            let mut stmt_upsert_status = tx
                .prepare_cached(
                    "INSERT INTO book_index_status (
                        item_id, status, section_count, word_count, error_message, indexed_at
                     ) VALUES (?1, 'indexed', ?2, ?3, '', ?4)",
                )
                .map_err(|err| err.to_string())?;

            let mut stats_by_item: HashMap<String, (i64, i64)> = HashMap::new();
            for sec in &payload.content_sections {
                if let Some(item_id) = item_id_by_slug.get(&sec.item_slug) {
                    let clean_title = clean_book_content_text(sec.section_title.trim(), 256);
                    let clean_body =
                        clean_book_content_text(sec.content.trim(), MAX_BOOK_CONTENT_SECTION_CHARS);
                    if clean_body.trim().is_empty() {
                        continue;
                    }
                    let words = clean_body.split_whitespace().count() as i64;
                    stmt_insert_sec
                        .execute(params![item_id, sec.page_number, clean_title, clean_body])
                        .map_err(|err| err.to_string())?;
                    let entry = stats_by_item.entry(item_id.clone()).or_insert((0, 0));
                    entry.0 += 1;
                    entry.1 += words;
                }
            }

            for (item_id, (sec_count, word_count)) in stats_by_item {
                stmt_upsert_status
                    .execute(params![item_id, sec_count, word_count, now])
                    .map_err(|err| err.to_string())?;
            }
        }

        tx.commit()
            .map_err(|err| format!("Error confirmando colección de ejemplo: {err}"))
    })
    .await
    .map_err(|_| "Error interno cargando colección de ejemplo.".to_string())?
}

fn clear_sample_library_items(conn: &Connection) -> Result<Vec<String>, String> {
    // Uses case-sensitive GLOB instead of case-insensitive LIKE.
    let mut stmt = conn
        .prepare_cached("DELETE FROM items WHERE file_path GLOB 'sample/*' RETURNING id")
        .map_err(|err| format!("Error preparando limpieza de ejemplo: {err}"))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|err| format!("Error limpiando colección de ejemplo: {err}"))?;
    let mut deleted_ids = Vec::new();
    for row in rows {
        deleted_ids.push(row.map_err(|err| format!("Error leyendo IDs eliminados: {err}"))?);
    }
    Ok(deleted_ids)
}

#[tauri::command]
pub async fn db_clear_sample_library(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<String>, String> {
    state
        .with_conn(|conn| clear_sample_library_items(conn))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_conn() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        configure_and_migrate_connection(&mut conn).unwrap();
        conn
    }

    #[test]
    fn runs_all_eight_migrations_and_verifies_pragmas() {
        let conn = test_conn();
        let fk: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        let rt: i64 = conn
            .query_row("PRAGMA recursive_triggers", [], |r| r.get(0))
            .unwrap();
        let temp_store: i64 = conn
            .query_row("PRAGMA temp_store", [], |r| r.get(0))
            .unwrap();
        let cache_size: i64 = conn
            .query_row("PRAGMA cache_size", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1);
        assert_eq!(rt, 1);
        assert_eq!(temp_store, 2); // MEMORY
        assert_eq!(cache_size, -16000);

        let applied: Vec<i64> = conn
            .prepare("SELECT version FROM _sqlx_migrations WHERE success = 1 ORDER BY version")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(applied, vec![1, 2, 3, 4, 5, 6, 7, 8]);

        let version: String = conn
            .query_row("SELECT sqlite_version()", [], |r| r.get(0))
            .unwrap();
        // Verify upgraded SQLite >= 3.54.0 (patches CVE-2025-29087, 6965, 7709, CVE-2026-119375)
        let parts: Vec<u32> = version.split('.').filter_map(|p| p.parse().ok()).collect();
        assert!(
            parts.len() >= 2 && (parts[0] > 3 || (parts[0] == 3 && parts[1] >= 54)),
            "SQLite version too old: {version}"
        );
    }

    #[test]
    fn blocks_attach_database_via_authorizer() {
        let conn = test_conn();
        let res = conn.execute("ATTACH DATABASE ':memory:' AS evil", []);
        assert!(
            res.is_err(),
            "ATTACH DATABASE must be denied by SQLite authorizer"
        );
    }

    #[test]
    fn schema_triggers_block_path_traversal_and_invalid_fields() {
        let conn = test_conn();
        let res = conn.execute(
            "INSERT INTO items (id, title, file_path, file_format) VALUES ('id1', 'Bad', 'books/../library.db', 'pdf')",
            [],
        );
        assert!(
            res.is_err(),
            "Traversal file_path must be rejected by trigger"
        );

        let res_cover = conn.execute(
            "INSERT INTO items (id, title, file_path, cover_path, file_format) VALUES ('id2', 'Bad', 'books/id2.pdf', 'covers/../evil.webp', 'pdf')",
            [],
        );
        assert!(
            res_cover.is_err(),
            "Traversal cover_path must be rejected by trigger"
        );

        let res_color = conn.execute(
            "INSERT INTO tags (id, name, color) VALUES ('t1', 'bad', 'red;url(evil)')",
            [],
        );
        assert!(
            res_color.is_err(),
            "Non-hex tag color must be rejected by trigger"
        );

        // Verify scoped items_security_validate_update still blocks invalid updates
        conn.execute(
            "INSERT INTO items (id, title, file_path, file_format) VALUES ('id3', 'Valid', 'books/id3.pdf', 'pdf')",
            [],
        )
        .unwrap();
        assert!(conn
            .execute(
                "UPDATE items SET status = 'reading', title = 'Updated' WHERE id = 'id3'",
                [],
            )
            .is_ok());
        assert!(conn
            .execute(
                "UPDATE items SET cover_path = 'covers/../bad.webp' WHERE id = 'id3'",
                [],
            )
            .is_err());
        assert!(conn
            .execute("UPDATE items SET current_page = -5 WHERE id = 'id3'", [],)
            .is_err());
        assert!(conn
            .execute("UPDATE items SET is_favorite = 2 WHERE id = 'id3'", [])
            .is_err());
    }

    #[test]
    fn shelf_self_parent_and_fk_conflicts_are_enforced() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO shelves (id, name, category) VALUES ('s1', 'Root', 'custom')",
            [],
        )
        .unwrap();
        assert!(
            conn.execute("UPDATE shelves SET parent_id = 's1' WHERE id = 's1'", [])
                .is_err(),
            "Self-parent shelf must fail"
        );
        // ON CONFLICT DO NOTHING still rejects missing foreign keys
        assert!(
            conn.execute(
                "INSERT INTO item_shelves (item_id, shelf_id) VALUES ('missing-item', 's1') ON CONFLICT(item_id, shelf_id) DO NOTHING",
                [],
            )
            .is_err(),
            "Missing FK must fail loudly"
        );
    }

    #[test]
    fn fts_smoke_test_runs_cleanly_in_memory() {
        let result = run_fts_smoke_test_sync().unwrap();
        assert!(result.ok);
        assert_eq!(
            result.matched_title.as_deref(),
            Some("Filosofía Local-First")
        );
    }

    #[test]
    fn external_content_fts_tracks_updates_and_cascade_deletes() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO items (id, title, author, file_path, file_format, notes)
             VALUES ('i1', 'Filosofía Política', 'Autor', 'books/i1.pdf', 'pdf', 'Apuntes iniciales')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color)
             VALUES ('h1', 'i1', 'Cita epistemológica', 'Nota propia', 3, 'amber')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO notes (id, title, content, folder, tags_json, item_id)
             VALUES ('n1', 'Resumen', 'Contenido sobre hermenéutica', 'Estudio', '[\"etica\"]', 'i1')",
            [],
        )
        .unwrap();

        let item_docs: i64 = conn
            .query_row("SELECT COUNT(*) FROM items_fts_docsize", [], |r| r.get(0))
            .unwrap();
        let hl_docs: i64 = conn
            .query_row("SELECT COUNT(*) FROM highlights_fts_docsize", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(item_docs, 1);
        assert_eq!(hl_docs, 1);

        // Update item title & delete item (ON DELETE CASCADE must clean highlights_fts via trigger)
        conn.execute(
            "UPDATE items SET title = 'Metafísica Contemporánea' WHERE id = 'i1'",
            [],
        )
        .unwrap();
        conn.execute("DELETE FROM items WHERE id = 'i1'", [])
            .unwrap();

        let item_docs_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM items_fts_docsize", [], |r| r.get(0))
            .unwrap();
        let hl_docs_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM highlights_fts_docsize", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(item_docs_after, 0);
        assert_eq!(hl_docs_after, 0);

        // SQLite FTS5 built-in integrity check verifies external content synchronization
        conn.execute(
            "INSERT INTO items_fts(items_fts) VALUES('integrity-check')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO highlights_fts(highlights_fts) VALUES('integrity-check')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO notes_fts(notes_fts) VALUES('integrity-check')",
            [],
        )
        .unwrap();
    }

    #[test]
    fn utc_iso_formatter_handles_epoch_and_leap_years() {
        assert_eq!(format_unix_millis_iso(0, 0), "1970-01-01T00:00:00.000Z");
        // 2000-02-29T12:34:56.789Z (leap century)
        assert_eq!(
            format_unix_millis_iso(951_827_696, 789),
            "2000-02-29T12:34:56.789Z"
        );
        // 2024-02-29T23:59:59.005Z (leap year)
        assert_eq!(
            format_unix_millis_iso(1_709_251_199, 5),
            "2024-02-29T23:59:59.005Z"
        );
    }

    #[test]
    fn clean_bounded_text_fast_and_slow_paths_match() {
        assert_eq!(clean_bounded_text("Hola mundo", 64), "Hola mundo");
        assert_eq!(clean_bounded_text("a\0b\0c", 64), "abc");
        assert_eq!(clean_bounded_text("Café📚123", 5), "Café📚");
    }

    #[test]
    fn shelf_tree_u32_aggregation_counts_distinct_descendant_items() {
        let mk_shelf = |id: &str, parent_id: Option<&str>| Shelf {
            id: id.to_string(),
            name: id.to_string(),
            parent_id: parent_id.map(str::to_string),
            category: "custom".to_string(),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let shelves = vec![
            mk_shelf("root", None),
            mk_shelf("child_a", Some("root")),
            mk_shelf("child_b", Some("root")),
        ];
        // item_1 belongs to both child_a and child_b -> root must count it once
        let links = vec![
            ("item_1".to_string(), "child_a".to_string()),
            ("item_1".to_string(), "child_b".to_string()),
            ("item_2".to_string(), "child_b".to_string()),
            ("item_3".to_string(), "root".to_string()),
        ];

        let res = aggregate_shelf_counts(shelves, links);
        assert_eq!(res[0].direct_item_count, 1);
        assert_eq!(res[0].item_count, 3);
        assert_eq!(res[1].direct_item_count, 1);
        assert_eq!(res[1].item_count, 1);
        assert_eq!(res[2].direct_item_count, 2);
        assert_eq!(res[2].item_count, 2);
    }

    #[test]
    fn flashcards_srs_and_fts_integrity() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO items (id, title, author, file_path, file_format)
             VALUES ('book1', 'Diseño Local-First', 'Kleppmann', 'books/book1.pdf', 'pdf')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color)
             VALUES ('hl1', 'book1', 'Los datos viven en disco local.', '¿Dónde viven los datos?', 4, 'amber')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO flashcards (id, highlight_id, item_id, card_type, front_markdown, back_markdown, source_quote, page_number, highlight_color, due_date)
             VALUES ('fc1', 'hl1', 'book1', 'qa', '¿Dónde viven los datos en epistemología local?', 'En disco local con SQLite.', 'Los datos viven en disco local.', 4, 'amber', '2026-12-12')",
            [],
        )
        .unwrap();

        // Trigger must reject malformed due_date and empty front
        assert!(conn
            .execute(
                "INSERT INTO flashcards (id, front_markdown, due_date) VALUES ('bad1', 'Ok', '12-12-2026')",
                [],
            )
            .is_err());
        assert!(conn
            .execute(
                "INSERT INTO flashcards (id, front_markdown, due_date) VALUES ('bad2', '   ', '2026-12-12')",
                [],
            )
            .is_err());

        // Accent-insensitive FTS5 lookup
        let matched: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM flashcards_fts WHERE flashcards_fts MATCH '\"epistemologia\"*'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(matched, 1);

        // Deleting highlight preserves flashcard (ON DELETE SET NULL)
        conn.execute("DELETE FROM highlights WHERE id = 'hl1'", [])
            .unwrap();
        let hl_after: Option<String> = conn
            .query_row(
                "SELECT highlight_id FROM flashcards WHERE id = 'fc1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(hl_after.is_none());

        // Deleting book cascades to flashcard and cleans FTS5
        conn.execute("DELETE FROM items WHERE id = 'book1'", [])
            .unwrap();
        let fc_docs_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM flashcards_fts_docsize", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(fc_docs_after, 0);
        conn.execute(
            "INSERT INTO flashcards_fts(flashcards_fts) VALUES('integrity-check')",
            [],
        )
        .unwrap();
    }

    #[test]
    fn book_content_fts_snippet_and_cascade_integrity() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO items (id, title, author, file_path, file_format)
             VALUES ('book1', 'Pensamiento Sistémico', 'Donella Meadows', 'books/book1.epub', 'epub')",
            [],
        )
        .unwrap();

        // Trigger must reject non-positive page_number and empty content
        assert!(conn
            .execute(
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content)
                 VALUES ('book1', 0, 'Intro', 'Texto válido')",
                [],
            )
            .is_err());
        assert!(conn
            .execute(
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content)
                 VALUES ('book1', 1, 'Intro', '   ')",
                [],
            )
            .is_err());

        conn.execute(
            "INSERT INTO book_content_sections (item_id, page_number, section_title, content)
             VALUES ('book1', 1, 'Capítulo 1', 'Los bucles de retroalimentación equilibran la epistemología de los sistemas complejos.')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO book_index_status (item_id, status, section_count, word_count)
             VALUES ('book1', 'indexed', 1, 12)",
            [],
        )
        .unwrap();

        let snippet: String = conn
            .query_row(
                "SELECT snippet(book_content_fts, -1, char(57344), char(57345), '…', 28)
                 FROM book_content_fts
                 WHERE book_content_fts MATCH '\"epistemologia\"*'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(snippet.contains('\u{E000}'));
        assert!(snippet.contains('\u{E001}'));
        assert!(snippet.contains("epistemología"));

        conn.execute("DELETE FROM items WHERE id = 'book1'", [])
            .unwrap();
        let docs_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM book_content_fts_docsize", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(docs_after, 0);
        let status_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM book_index_status", [], |r| r.get(0))
            .unwrap();
        assert_eq!(status_after, 0);
        conn.execute(
            "INSERT INTO book_content_fts(book_content_fts) VALUES('integrity-check')",
            [],
        )
        .unwrap();
    }

    #[test]
    fn study_session_falls_back_to_null_when_item_id_is_missing() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO items (id, title, author, file_path, file_format)
             VALUES ('book-1', 'Libro Existente', 'Autor', 'books/book-1.pdf', 'pdf')",
            [],
        )
        .unwrap();

        let mk_input = |item_id: Option<&str>| CreateStudySessionInput {
            item_id: item_id.map(str::to_string),
            phase: "focus".to_string(),
            planned_seconds: 1500.0,
            duration_seconds: 1500.0,
            completed: true,
            started_at: "2026-12-13T10:00:00Z".to_string(),
            ended_at: "2026-12-13T10:25:00Z".to_string(),
            local_date: "2026-12-13".to_string(),
            local_hour: 10.0,
        };

        let valid = insert_study_session(&conn, mk_input(Some("book-1"))).unwrap();
        assert_eq!(valid.item_id.as_deref(), Some("book-1"));

        let missing = insert_study_session(&conn, mk_input(Some("deleted-book-id"))).unwrap();
        assert!(missing.item_id.is_none());

        let blank = insert_study_session(&conn, mk_input(Some("   "))).unwrap();
        assert!(blank.item_id.is_none());
    }

    #[test]
    fn clear_sample_library_returns_deleted_sample_ids_only() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO items (id, title, author, file_path, file_format)
             VALUES ('sample-1', 'Demo', 'Autor', 'sample/demo.pdf', 'pdf')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO items (id, title, author, file_path, file_format)
             VALUES ('real-1', 'Real', 'Autor', 'books/real.pdf', 'pdf')",
            [],
        )
        .unwrap();

        let deleted = clear_sample_library_items(&conn).unwrap();
        assert_eq!(deleted, vec!["sample-1".to_string()]);

        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM items WHERE id = 'real-1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(remaining, 1);
    }

    #[test]
    fn fts5_filters_push_down_before_limit_and_book_options_are_unbounded() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO items (id, title, author, status, file_path, file_format, updated_at)
             VALUES ('book-target', 'Libro Objetivo', 'Autor', 'reading', 'books/book-target.pdf', 'pdf', '2026-12-13T12:00:00Z')",
            [],
        )
        .unwrap();

        for idx in 0..109 {
            let book_id = format!("book-extra-{idx:03}");
            conn.execute(
                "INSERT INTO items (id, title, author, status, file_path, file_format, updated_at)
                 VALUES (?1, ?2, 'Autor', 'to_read', ?3, 'pdf', '2026-12-13T11:00:00Z')",
                params![
                    book_id,
                    format!("Extra {idx:03}"),
                    format!("books/{book_id}.pdf")
                ],
            )
            .unwrap();
        }

        // Verify book options list no longer truncates at LIMIT 100 and keeps reading book first.
        let book_options = list_pomodoro_book_options(&conn).unwrap();
        assert_eq!(book_options.len(), 110);
        assert_eq!(book_options[0].id, "book-target");

        // Insert 60 newer distracting rows + older matching rows per domain, then verify LIMIT 50
        // returns the matching rows when SQLite pushes filters down before LIMIT.
        conn.execute(
            "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color, created_at, updated_at)
             VALUES ('hl-target', 'book-target', 'epistemologia objetivo precisa', '', 12, 'mint', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO notes (id, title, content, folder, tags_json, item_id, is_pinned, created_at, updated_at)
             VALUES ('note-folder', 'Nota Carpeta', 'epistemologia en carpeta', 'Proyectos', '[]', 'book-target', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO notes (id, title, content, folder, tags_json, item_id, is_pinned, created_at, updated_at)
             VALUES ('note-root-none', 'Nota Raiz Libre', 'epistemologia libre raiz', '', '[]', NULL, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO flashcards (id, highlight_id, item_id, card_type, front_markdown, back_markdown, source_quote, page_number, state, due_date, interval_days, ease_factor, repetitions, lapses, is_suspended, created_at, updated_at)
             VALUES ('fc-mature-due', NULL, 'book-target', 'cloze', 'La {{c1::epistemologia}} estudia el saber', '', 'epistemologia', 5, 'review', '2026-12-10', 30, 2.5, 4, 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO flashcards (id, highlight_id, item_id, card_type, front_markdown, back_markdown, source_quote, page_number, state, due_date, interval_days, ease_factor, repetitions, lapses, is_suspended, created_at, updated_at)
             VALUES ('fc-suspended', NULL, 'book-target', 'recall', 'Cita epistemologia suspendida', '', 'epistemologia', 7, 'new', '2026-12-20', 0, 2.5, 0, 0, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();

        for idx in 0..60 {
            let ts = format!("2026-12-13T10:{:02}:00Z", idx % 60);
            conn.execute(
                "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color, created_at, updated_at)
                 VALUES (?1, 'book-extra-000', 'epistemologia distractor comun', '', 1, 'amber', ?2, ?2)",
                params![format!("hl-noise-{idx:02}"), ts],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO notes (id, title, content, folder, tags_json, item_id, is_pinned, created_at, updated_at)
                 VALUES (?1, ?2, 'epistemologia distractor comun', 'Archivo', '[]', 'book-extra-000', 0, ?3, ?3)",
                params![format!("note-noise-{idx:02}"), format!("Noise {idx}"), ts],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO flashcards (id, highlight_id, item_id, card_type, front_markdown, back_markdown, source_quote, page_number, state, due_date, interval_days, ease_factor, repetitions, lapses, is_suspended, created_at, updated_at)
                 VALUES (?1, NULL, 'book-extra-000', 'qa', 'Pregunta epistemologia distractor', 'Respuesta', '', 1, 'learning', '2026-12-30', 1, 2.5, 1, 0, 0, ?2, ?2)",
                params![format!("fc-noise-{idx:02}"), ts],
            )
            .unwrap();
        }

        let hl_hits = search_highlights_fts(
            &conn,
            "epistemologia",
            Some("mint"),
            Some("book-target"),
            Some(50),
        )
        .unwrap();
        assert_eq!(hl_hits.len(), 1);
        assert_eq!(hl_hits[0].id, "hl-target");

        let note_folder_hits = search_notes_fts(
            &conn,
            "epistemologia",
            Some("Proyectos"),
            Some("book-target"),
            false,
            Some(50),
        )
        .unwrap();
        assert_eq!(note_folder_hits.len(), 1);
        assert_eq!(note_folder_hits[0].id, "note-folder");

        let note_root_hits =
            search_notes_fts(&conn, "epistemologia", Some(""), None, true, Some(50)).unwrap();
        assert_eq!(note_root_hits.len(), 1);
        assert_eq!(note_root_hits[0].id, "note-root-none");

        let fc_mature = search_flashcards_fts(
            &conn,
            "epistemologia",
            FlashcardFtsFilters {
                item_id: Some("book-target"),
                card_type: Some("cloze"),
                status: Some("mature"),
                local_date: None,
            },
            Some(50),
        )
        .unwrap();
        assert_eq!(fc_mature.len(), 1);
        assert_eq!(fc_mature[0].id, "fc-mature-due");

        let fc_due = search_flashcards_fts(
            &conn,
            "epistemologia",
            FlashcardFtsFilters {
                status: Some("due"),
                local_date: Some("2026-12-13"),
                ..Default::default()
            },
            Some(50),
        )
        .unwrap();
        assert_eq!(fc_due.len(), 1);
        assert_eq!(fc_due[0].id, "fc-mature-due");

        let fc_suspended = search_flashcards_fts(
            &conn,
            "epistemologia",
            FlashcardFtsFilters {
                item_id: Some("book-target"),
                card_type: Some("recall"),
                status: Some("suspended"),
                local_date: None,
            },
            Some(50),
        )
        .unwrap();
        assert_eq!(fc_suspended.len(), 1);
        assert_eq!(fc_suspended[0].id, "fc-suspended");
    }

    #[test]
    fn critical_db_commands_enforce_contracts() {
        let mut conn = test_conn();
        conn.execute(
            "INSERT INTO items (id, title, author, status, file_path, file_format, page_count, current_page)
             VALUES ('book-1', 'Libro Test', 'Autor', 'inbox', 'books/book-1.pdf', 'pdf', 100, 1)",
            [],
        )
        .unwrap();

        // save_reading_progress transitions inbox -> reading, clamps page, and marks finished
        let progressed = save_reading_progress(
            &mut conn,
            SaveReadingProgressInput {
                item_id: "book-1".to_string(),
                current_page: 250.0,
                page_count: Some(120.0),
                mark_finished: None,
            },
        )
        .unwrap()
        .expect("updated item");
        assert_eq!(progressed.status, "reading");
        assert_eq!(progressed.page_count, 120);
        assert_eq!(progressed.current_page, 120);

        let finished = save_reading_progress(
            &mut conn,
            SaveReadingProgressInput {
                item_id: "book-1".to_string(),
                current_page: 120.0,
                page_count: None,
                mark_finished: Some(true),
            },
        )
        .unwrap()
        .expect("finished item");
        assert_eq!(finished.status, "finished");
        assert!(save_reading_progress(
            &mut conn,
            SaveReadingProgressInput {
                item_id: "missing".to_string(),
                current_page: 1.0,
                page_count: None,
                mark_finished: None,
            },
        )
        .unwrap()
        .is_none());

        // insert_highlight + insert_note + review_flashcard + replace_book_content_index
        let hl = insert_highlight(
            &conn,
            CreateHighlightInput {
                item_id: "book-1".to_string(),
                quote_text: "Cita verificada".to_string(),
                note_markdown: Some("Nota".to_string()),
                page_number: Some(4),
                location_cfi: None,
                color: Some("mint".to_string()),
            },
        )
        .unwrap();
        assert_eq!(hl.color, "mint");

        let note = insert_note(
            &conn,
            CreateNoteInput {
                title: "Mi Nota".to_string(),
                content: Some("Contenido".to_string()),
                folder: Some("../Temp/CON".to_string()),
                tags: Some(vec!["#tema".to_string(), "tema".to_string()]),
                item_id: Some("book-1".to_string()),
                is_pinned: Some(true),
            },
        )
        .unwrap();
        assert_eq!(note.folder, "Temp/_CON");
        assert_eq!(note.is_pinned, 1);

        conn.execute(
            "INSERT INTO flashcards (id, item_id, card_type, front_markdown, back_markdown, due_date)
             VALUES ('fc-review-1', 'book-1', 'qa', 'Pregunta', 'Respuesta', '2026-12-13')",
            [],
        )
        .unwrap();
        let review = review_flashcard(
            &mut conn,
            ReviewFlashcardInput {
                id: "fc-review-1".to_string(),
                rating: 3,
                local_date: "2026-12-13".to_string(),
                review_duration_ms: Some(1200),
            },
        )
        .unwrap();
        assert_eq!(review.card.repetitions, 1);
        assert!(review.next_interval_days >= 1);

        let idx_status = replace_book_content_index(
            &mut conn,
            ReplaceBookContentInput {
                item_id: "book-1".to_string(),
                sections: vec![BookContentSectionInput {
                    page_number: 1,
                    section_title: Some("Cap 1".to_string()),
                    content: "Texto indexado de prueba".to_string(),
                }],
                status: Some("indexed".to_string()),
                error_message: None,
            },
        )
        .unwrap();
        assert_eq!(idx_status.status, "indexed");
        assert_eq!(idx_status.section_count, 1);
    }
}
