use crate::error::AppError;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256, Sha384};
use std::collections::HashMap;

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

    let applied: Vec<(i64, Vec<u8>)> = {
        let mut stmt = conn
            .prepare(
                "SELECT version, checksum FROM _sqlx_migrations WHERE success = 1 ORDER BY version",
            )
            .map_err(|err| {
                AppError::from_sqlite("Error consultando migraciones del respaldo", err)
            })?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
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
    let mut max_version = 0i64;

    for (version, stored_checksum) in applied {
        if version > latest {
            return Err(AppError::validation(format!(
                "Este respaldo fue creado con una versión más reciente de Librory (esquema v{version}). Actualiza Librory antes de restaurarlo."
            )));
        }
        if let Some(spec) = specs.iter().find(|s| s.version == version) {
            let canonical_checksum = sha256_lf_normalized(spec.sql);
            if !matches_known_migration_checksum(&stored_checksum, spec.sql, &canonical_checksum) {
                return Err(AppError::database(format!(
                    "Checksum incompatible para migración {version} en el respaldo."
                )));
            }
        }
        if version > max_version {
            max_version = version;
        }
    }

    Ok(max_version)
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
    conn.set_prepared_statement_cache_capacity(READER_STMT_CACHE_CAPACITY);
    install_security_authorizer(conn)
}

pub fn configure_and_migrate_connection(conn: &mut Connection) -> Result<(), AppError> {
    // 1. Set busy_timeout FIRST so journal_mode = WAL and VACUUM never fail immediately under contention.
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA foreign_keys = ON;
         PRAGMA recursive_triggers = ON;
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
