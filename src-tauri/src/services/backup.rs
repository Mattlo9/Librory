use crate::db::{migrations, remove_wal_sidecars, repos, DbState};
use crate::error::AppError;
use crate::services::storage::{
    restrict_dir_permissions, restrict_file_permissions, retry_fs_op, MAX_BOOK_READ_BYTES,
    MAX_COVER_WRITE_BYTES,
};
use crate::services::{book_protocol, epub};
use crate::time;
use crate::validation::{
    ensure_not_symlink, is_windows_reserved_name, reject_unsafe_os_path,
    strip_windows_verbatim_prefix, validate_book_relative_path, validate_cover_relative_path,
    validate_epub_magic, validate_pdf_magic, validate_webp_magic,
};
use rusqlite::{backup::Backup, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const IO_BUFFER_SIZE: usize = 256 * 1024;
const BACKUP_FORMAT_NAME: &str = "librory-backup";
const BACKUP_FORMAT_VERSION: u32 = 1;
const MANIFEST_ENTRY_NAME: &str = "manifest.json";
const DB_ENTRY_NAME: &str = "library.db";
const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const ZIP_MAGIC: &[u8; 4] = b"PK\x03\x04";

const MAX_BACKUP_ZIP_ENTRIES: usize = 20_000;
const MAX_MANIFEST_BYTES: u64 = 32 * 1024 * 1024; // 32 MiB
const MAX_DB_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
const MAX_TOTAL_RESTORE_BYTES: u64 = 16 * 1024 * 1024 * 1024; // 16 GiB
const MAX_SAFETY_BACKUPS: usize = 5;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BackupReport {
    pub path: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub size_bytes: u64,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BackupCounts {
    #[cfg_attr(test, ts(type = "number"))]
    pub items: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub highlights: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub notes: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub flashcards: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub shelves: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub tags: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub study_sessions: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub book_files: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub cover_files: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum BackupArchiveKind {
    FullZip,
    SqliteOnly,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FullBackupReport {
    pub path: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub size_bytes: u64,
    pub created_at: String,
    pub app_version: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub schema_version: i64,
    pub counts: BackupCounts,
    pub missing_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BackupInspectReport {
    pub restore_token: String,
    pub source_filename: String,
    pub kind: BackupArchiveKind,
    #[cfg_attr(test, ts(type = "number"))]
    pub size_bytes: u64,
    pub created_at: Option<String>,
    pub app_version: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub schema_version: i64,
    pub counts: BackupCounts,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RestoreReport {
    pub kind: BackupArchiveKind,
    pub restored_at: String,
    pub counts: BackupCounts,
    pub safety_backup_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupManifestFile {
    path: String,
    sha256: String,
    size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupManifest {
    format: String,
    format_version: u32,
    app_version: String,
    created_at: String,
    schema_version: i64,
    counts: BackupCounts,
    db_sha256: String,
    db_size_bytes: u64,
    files: Vec<BackupManifestFile>,
}

#[derive(Debug, Clone)]
pub struct PendingRestoreEntry {
    pub token: String,
    pub path: PathBuf,
    pub kind: BackupArchiveKind,
    pub file_size: u64,
}

/// Holds a single-use approval token for a user-picked backup file verified via
/// `pick_and_inspect_backup`, preventing arbitrary path restoration from IPC.
#[derive(Default, Clone)]
pub struct PendingRestoreState {
    inner: Arc<Mutex<Option<PendingRestoreEntry>>>,
}

impl PendingRestoreState {
    pub fn register(&self, path: PathBuf, kind: BackupArchiveKind, file_size: u64) -> String {
        let token = uuid::Uuid::new_v4().to_string();
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(PendingRestoreEntry {
            token: token.clone(),
            path,
            kind,
            file_size,
        });
        token
    }

    pub fn consume(&self, token: &str) -> Result<PendingRestoreEntry, AppError> {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let matches = guard.as_ref().is_some_and(|entry| entry.token == token);
        if !matches {
            return Err(AppError::validation(
                "La autorización de restauración ha caducado o no es válida. Vuelve a seleccionar el respaldo.",
            ));
        }
        guard.take().ok_or_else(|| {
            AppError::validation("No hay ningún respaldo pendiente de restauración.")
        })
    }
}

fn resolve_backup_extension(path: &Path) -> PathBuf {
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("db") || ext.eq_ignore_ascii_case("sqlite") => {
            path.to_path_buf()
        }
        _ => {
            let mut updated = path.to_path_buf();
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("librory-backup");
            updated.set_file_name(format!("{file_name}.db"));
            updated
        }
    }
}

fn resolve_zip_extension(path: &Path) -> PathBuf {
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("zip") => path.to_path_buf(),
        _ => {
            let mut updated = path.to_path_buf();
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("librory-full-backup");
            updated.set_file_name(format!("{file_name}.zip"));
            updated
        }
    }
}

fn validate_target_save_path(
    raw_path: &Path,
    resolve_fn: fn(&Path) -> PathBuf,
) -> Result<(PathBuf, PathBuf), AppError> {
    reject_unsafe_os_path(raw_path).map_err(AppError::validation)?;
    let resolved = resolve_fn(raw_path);
    reject_unsafe_os_path(&resolved).map_err(AppError::validation)?;

    if let Some(stem) = resolved.file_stem().and_then(|s| s.to_str()) {
        if is_windows_reserved_name(stem) {
            return Err(AppError::validation(
                "El nombre de archivo destino es un nombre reservado del sistema.",
            ));
        }
    }

    ensure_not_symlink(&resolved).map_err(AppError::validation)?;
    let Some(parent) = resolved.parent() else {
        return Err(AppError::validation(
            "La ruta destino no contiene una carpeta válida.",
        ));
    };
    if parent.as_os_str().is_empty() || !parent.is_dir() {
        return Err(AppError::validation(
            "La carpeta destino seleccionada no existe.",
        ));
    }
    ensure_not_symlink(parent).map_err(AppError::validation)?;
    let parent_buf = parent.to_path_buf();
    Ok((resolved, parent_buf))
}

fn open_readonly_sqlite(db_path: &Path) -> Result<Connection, AppError> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let mut conn = Connection::open_with_flags(db_path, flags)
        .map_err(|err| AppError::from_sqlite("Error abriendo base de datos de respaldo", err))?;
    migrations::configure_readonly_connection(&mut conn)?;
    Ok(conn)
}

fn query_table_count(conn: &Connection, table: &str) -> Result<u64, AppError> {
    let sql = match table {
        "items" => "SELECT COUNT(*) FROM items",
        "highlights" => "SELECT COUNT(*) FROM highlights",
        "notes" => "SELECT COUNT(*) FROM notes",
        "flashcards" => "SELECT COUNT(*) FROM flashcards",
        "shelves" => "SELECT COUNT(*) FROM shelves",
        "tags" => "SELECT COUNT(*) FROM tags",
        "study_sessions" => "SELECT COUNT(*) FROM study_sessions",
        _ => return Err(AppError::internal("Tabla de conteo no autorizada.")),
    };
    let count: i64 = conn
        .query_row(sql, [], |row| row.get(0))
        .map_err(|err| AppError::from_sqlite("Error contando registros del respaldo", err))?;
    Ok(count.max(0) as u64)
}

fn query_db_counts(
    conn: &Connection,
    book_files: u64,
    cover_files: u64,
) -> Result<BackupCounts, AppError> {
    let has_table = |name: &str| -> Result<bool, AppError> {
        let exists: i64 = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                [name],
                |r| r.get(0),
            )
            .map_err(|err| AppError::from_sqlite("Error verificando tabla del respaldo", err))?;
        Ok(exists != 0)
    };

    Ok(BackupCounts {
        items: query_table_count(conn, "items")?,
        highlights: query_table_count(conn, "highlights")?,
        notes: query_table_count(conn, "notes")?,
        flashcards: query_table_count(conn, "flashcards")?,
        shelves: query_table_count(conn, "shelves")?,
        tags: query_table_count(conn, "tags")?,
        study_sessions: if has_table("study_sessions")? {
            query_table_count(conn, "study_sessions")?
        } else {
            0
        },
        book_files,
        cover_files,
    })
}

fn verify_sqlite_quick_check(conn: &Connection) -> Result<(), AppError> {
    let check_status: String = conn
        .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))
        .map_err(|err| AppError::from_sqlite("Error verificando integridad SQLite", err))?;
    if !check_status.eq_ignore_ascii_case("ok") {
        return Err(AppError::database(
            "El archivo de respaldo no superó la verificación de integridad.",
        ));
    }
    Ok(())
}

fn hash_and_copy<R: Read, W: Write>(
    reader: &mut R,
    writer: &mut W,
    max_bytes: u64,
    capture_header: bool,
) -> Result<(String, u64, Vec<u8>), AppError> {
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; IO_BUFFER_SIZE];
    let mut total = 0u64;
    let mut header = Vec::with_capacity(if capture_header { 1024 } else { 0 });

    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(read_bytes) => read_bytes,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(AppError::io("Error leyendo flujo de datos del respaldo.")),
        };
        total = total.saturating_add(n as u64);
        if total > max_bytes {
            return Err(AppError::validation(
                "Un archivo dentro del respaldo supera el tamaño máximo permitido.",
            ));
        }
        if capture_header && header.len() < 1024 {
            let need = 1024 - header.len();
            header.extend_from_slice(&buf[..n.min(need)]);
        }
        hasher.update(&buf[..n]);
        writer
            .write_all(&buf[..n])
            .map_err(|_| AppError::io("Error escribiendo datos del respaldo."))?;
    }

    Ok((hex::encode(hasher.finalize()), total, header))
}

fn detect_backup_kind(path: &Path) -> Result<BackupArchiveKind, AppError> {
    let mut file = File::open(path)
        .map_err(|_| AppError::io("No se pudo abrir el archivo de respaldo seleccionado."))?;
    let mut header = [0u8; 16];
    let mut n = 0usize;
    while n < header.len() {
        match file.read(&mut header[n..]) {
            Ok(0) => break,
            Ok(read_bytes) => n += read_bytes,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => {
                return Err(AppError::io(
                    "No se pudo leer la cabecera del archivo de respaldo.",
                ))
            }
        }
    }
    if n >= 16 && &header[..16] == SQLITE_MAGIC {
        return Ok(BackupArchiveKind::SqliteOnly);
    }
    if n >= 4 && &header[..4] == ZIP_MAGIC {
        return Ok(BackupArchiveKind::FullZip);
    }
    Err(AppError::validation(
        "El archivo seleccionado no es un respaldo válido (.zip o SQLite .db) de Librory.",
    ))
}

enum BackupEntryKind {
    Manifest,
    Database,
    Book,
    Cover,
}

fn classify_backup_entry(name: &str) -> Result<BackupEntryKind, AppError> {
    if name.is_empty()
        || name.contains('\0')
        || name.contains('\\')
        || name.starts_with('/')
        || name.contains("..")
    {
        return Err(AppError::validation(
            "El archivo .zip contiene una ruta no permitida.",
        ));
    }
    if name == MANIFEST_ENTRY_NAME {
        return Ok(BackupEntryKind::Manifest);
    }
    if name == DB_ENTRY_NAME {
        return Ok(BackupEntryKind::Database);
    }
    if validate_book_relative_path(name).is_ok() {
        return Ok(BackupEntryKind::Book);
    }
    if validate_cover_relative_path(name).is_ok() {
        return Ok(BackupEntryKind::Cover);
    }
    Err(AppError::validation(
        "El archivo .zip contiene elementos inesperados o no autorizados.",
    ))
}

fn is_zip_entry_symlink(entry: &zip::read::ZipFile<'_, File>) -> bool {
    if entry.is_symlink() {
        return true;
    }
    entry
        .unix_mode()
        .is_some_and(|mode| (mode & 0o170000) == 0o120000)
}

struct ValidatedZipIndex {
    manifest: BackupManifest,
    files_by_path: HashMap<String, BackupManifestFile>,
    ordered_paths: Vec<String>,
}

fn validate_and_index_zip(archive: &mut ZipArchive<File>) -> Result<ValidatedZipIndex, AppError> {
    let entry_count = archive.len();
    if entry_count == 0 || entry_count > MAX_BACKUP_ZIP_ENTRIES {
        return Err(AppError::validation(
            "El archivo .zip está vacío o excede el máximo de entradas permitido.",
        ));
    }

    let mut seen_names = HashSet::with_capacity(entry_count);
    let mut storage_entries = HashSet::new();
    let mut has_manifest = false;
    let mut has_db = false;
    let mut manifest_bytes: Option<Vec<u8>> = None;

    for idx in 0..entry_count {
        let entry = archive
            .by_index(idx)
            .map_err(|_| AppError::validation("El archivo .zip de respaldo está dañado."))?;
        if is_zip_entry_symlink(&entry) {
            return Err(AppError::validation(
                "El archivo .zip contiene enlaces simbólicos no permitidos.",
            ));
        }
        let name = entry
            .name()
            .map_err(|_| {
                AppError::validation("El archivo .zip contiene un nombre de entrada inválido.")
            })?
            .to_string();
        if entry.is_dir() {
            let trimmed = name.trim_end_matches('/');
            if trimmed != "books" && trimmed != "covers" {
                return Err(AppError::validation(
                    "El archivo .zip contiene carpetas no autorizadas.",
                ));
            }
            continue;
        }

        if !seen_names.insert(name.clone()) {
            return Err(AppError::validation(
                "El archivo .zip contiene entradas duplicadas.",
            ));
        }

        match classify_backup_entry(&name)? {
            BackupEntryKind::Manifest => {
                has_manifest = true;
                let mut data = Vec::new();
                entry
                    .take(MAX_MANIFEST_BYTES + 1)
                    .read_to_end(&mut data)
                    .map_err(|_| {
                        AppError::validation("No se pudo leer manifest.json del respaldo.")
                    })?;
                if data.len() as u64 > MAX_MANIFEST_BYTES {
                    return Err(AppError::validation(
                        "El manifiesto del respaldo supera el tamaño máximo permitido.",
                    ));
                }
                manifest_bytes = Some(data);
            }
            BackupEntryKind::Database => {
                has_db = true;
            }
            BackupEntryKind::Book | BackupEntryKind::Cover => {
                storage_entries.insert(name);
            }
        }
    }

    if !has_manifest || !has_db {
        return Err(AppError::validation(
            "El archivo .zip no contiene manifest.json o library.db.",
        ));
    }

    let manifest: BackupManifest = serde_json::from_slice(&manifest_bytes.unwrap_or_default())
        .map_err(|_| AppError::validation("El archivo manifest.json del respaldo no es válido."))?;

    if manifest.format != BACKUP_FORMAT_NAME || manifest.format_version != BACKUP_FORMAT_VERSION {
        return Err(AppError::validation(
            "Formato o versión de manifiesto de respaldo no compatible.",
        ));
    }

    let mut manifest_map = HashMap::with_capacity(manifest.files.len());
    let mut total_declared = manifest.db_size_bytes;
    if manifest.db_size_bytes > MAX_DB_BYTES {
        return Err(AppError::validation(
            "La base de datos declarada en el respaldo excede el tamaño máximo permitido.",
        ));
    }

    for entry in &manifest.files {
        let kind = classify_backup_entry(&entry.path)?;
        let max_file = match kind {
            BackupEntryKind::Book => MAX_BOOK_READ_BYTES,
            BackupEntryKind::Cover => MAX_COVER_WRITE_BYTES as u64,
            _ => {
                return Err(AppError::validation(
                    "El manifiesto declara una ruta de almacenamiento no permitida.",
                ));
            }
        };
        if entry.size_bytes > max_file {
            return Err(AppError::validation(
                "El manifiesto declara un archivo que excede el tamaño máximo permitido.",
            ));
        }
        if entry.sha256.len() != 64 || !entry.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(AppError::validation(
                "El manifiesto contiene una firma SHA-256 inválida.",
            ));
        }
        total_declared = total_declared.saturating_add(entry.size_bytes);
        if total_declared > MAX_TOTAL_RESTORE_BYTES {
            return Err(AppError::validation(
                "El respaldo supera el límite máximo permitido para restauración (16 GB).",
            ));
        }
        if manifest_map
            .insert(entry.path.clone(), entry.clone())
            .is_some()
        {
            return Err(AppError::validation(
                "El manifiesto contiene archivos duplicados.",
            ));
        }
        if !storage_entries.contains(&entry.path) {
            return Err(AppError::validation(
                "El respaldo está incompleto: falta un archivo declarado en manifest.json.",
            ));
        }
    }

    if manifest_map.len() != storage_entries.len() {
        return Err(AppError::validation(
            "El archivo .zip contiene archivos no declarados en manifest.json.",
        ));
    }

    let mut ordered_paths: Vec<String> = manifest_map.keys().cloned().collect();
    ordered_paths.sort();

    Ok(ValidatedZipIndex {
        manifest,
        files_by_path: manifest_map,
        ordered_paths,
    })
}

fn format_safety_backup_timestamp(iso_utc: &str) -> String {
    let digits: String = iso_utc.chars().filter(|ch| ch.is_ascii_digit()).collect();
    let date_part = digits.get(0..8).unwrap_or("00000000");
    let time_part = digits.get(8..14).unwrap_or("000000");
    format!("{date_part}-{time_part}")
}

fn create_safety_backup(pool: &DbState, app_config: &Path) -> Result<String, AppError> {
    let backups_dir = app_config.join("backups");
    fs::create_dir_all(&backups_dir)
        .map_err(|_| AppError::io("No se pudo crear la carpeta de copias de seguridad."))?;
    restrict_dir_permissions(&backups_dir);

    let stamp = format_safety_backup_timestamp(&time::utc_now_iso());
    let short_id = uuid::Uuid::new_v4().simple().to_string();
    let suffix = &short_id[..8];
    let target = backups_dir.join(format!("pre-restore-{stamp}-{suffix}.db"));
    let report = backup_database_to_path(pool, &target)?;

    // Prune oldest pre-restore snapshots keeping the newest MAX_SAFETY_BACKUPS.
    let mut snapshots: Vec<(String, PathBuf)> = fs::read_dir(&backups_dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("pre-restore-") && name.ends_with(".db") {
                Some((name, entry.path()))
            } else {
                None
            }
        })
        .collect();
    snapshots.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, old_path) in snapshots.into_iter().skip(MAX_SAFETY_BACKUPS) {
        let _ = retry_fs_op(|| fs::remove_file(&old_path));
    }

    Ok(report.path)
}

/// Performs an online, WAL-consistent SQLite backup to `target_path` via a temporary sibling,
/// runs `PRAGMA quick_check(1)` on the snapshot, and swaps it atomically onto `target_path`.
pub fn backup_database_to_path(
    pool: &DbState,
    target_path: &Path,
) -> Result<BackupReport, AppError> {
    let (resolved, parent) = validate_target_save_path(target_path, resolve_backup_extension)?;
    let tmp_path = parent.join(format!(".librory_backup_{}.tmp", uuid::Uuid::new_v4()));

    let backup_result = (|| -> Result<(), AppError> {
        let mut dst_conn = Connection::open(&tmp_path)
            .map_err(|err| AppError::from_sqlite("Error creando archivo de respaldo", err))?;

        pool.with_read(|src_conn| {
            let backup = Backup::new(src_conn, &mut dst_conn)
                .map_err(|err| AppError::from_sqlite("Error inicializando respaldo SQLite", err))?;
            backup
                .run_to_completion(1024, Duration::from_millis(1), None)
                .map_err(|err| AppError::from_sqlite("Error copiando páginas de respaldo", err))?;
            Ok(())
        })?;

        verify_sqlite_quick_check(&dst_conn)?;
        drop(dst_conn);
        restrict_file_permissions(&tmp_path);

        ensure_not_symlink(&resolved).map_err(AppError::validation)?;
        retry_fs_op(|| fs::rename(&tmp_path, &resolved))
            .map_err(|_| AppError::io("No se pudo guardar el respaldo de la base de datos."))?;
        Ok(())
    })();

    if backup_result.is_err() {
        let _ = retry_fs_op(|| fs::remove_file(&tmp_path));
    }
    backup_result?;

    let size_bytes = fs::metadata(&resolved).map(|m| m.len()).unwrap_or(0);
    Ok(BackupReport {
        path: strip_windows_verbatim_prefix(&resolved),
        size_bytes,
        created_at: time::utc_now_iso(),
    })
}

/// Builds a portable full `.zip` backup containing `manifest.json`, a WAL-consistent `library.db`
/// snapshot, and all referenced `books/` and `covers/` files verified with SHA-256 checksums.
pub fn backup_full_library_to_path(
    pool: &DbState,
    app_data: &Path,
    target_path: &Path,
    app_version: &str,
) -> Result<FullBackupReport, AppError> {
    let (resolved, parent) = validate_target_save_path(target_path, resolve_zip_extension)?;
    let tmp_zip_path = parent.join(format!(".librory_full_backup_{}.tmp", uuid::Uuid::new_v4()));
    let tmp_db_path = parent.join(format!(".librory_snapshot_{}.db", uuid::Uuid::new_v4()));

    let result = (|| -> Result<FullBackupReport, AppError> {
        backup_database_to_path(pool, &tmp_db_path)?;

        // `backup_database_to_path` already verified `PRAGMA quick_check(1)` on `tmp_db_path`.
        let (schema_version, base_counts, referenced_paths) = {
            let conn = open_readonly_sqlite(&tmp_db_path)?;
            let schema = migrations::verify_migration_compatibility(&conn)?;
            let counts = query_db_counts(&conn, 0, 0)?;
            let refs = repos::items::list_referenced_storage_paths(&conn)?;
            (schema, counts, refs)
        };

        let mut sorted_paths: Vec<String> = referenced_paths.into_iter().collect();
        sorted_paths.sort();

        let zip_file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_zip_path)
            .map_err(|_| AppError::io("No se pudo crear el archivo .zip temporal de respaldo."))?;
        let mut zip = ZipWriter::new(BufWriter::with_capacity(IO_BUFFER_SIZE, zip_file));

        let deflated_opts =
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let stored_opts =
            SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

        // Single-pass stream + SHA-256 for library.db stored uncompressed (blobs are already zstd-compressed).
        zip.start_file(DB_ENTRY_NAME, stored_opts)
            .map_err(|_| AppError::io("Error inicializando library.db en el archivo .zip."))?;
        let mut db_reader = File::open(&tmp_db_path)
            .map_err(|_| AppError::io("No se pudo leer el snapshot SQLite."))?;
        let expected_db_len = db_reader
            .metadata()
            .map_err(|_| AppError::io("No se pudo inspeccionar el snapshot SQLite."))?
            .len();
        let (db_sha256, db_size_bytes, _) =
            hash_and_copy(&mut db_reader, &mut zip, MAX_DB_BYTES, false)?;
        drop(db_reader);
        if db_size_bytes != expected_db_len {
            return Err(AppError::io(
                "El tamaño de library.db cambió durante la creación del respaldo.",
            ));
        }

        let books_dir = app_data.join("books");
        let covers_dir = app_data.join("covers");
        let canonical_books_dir = fs::canonicalize(&books_dir).ok();
        let canonical_covers_dir = fs::canonicalize(&covers_dir).ok();

        let mut manifest_files = Vec::new();
        let mut missing_files = Vec::new();
        let mut book_files = 0u64;
        let mut cover_files = 0u64;

        for rel_path in sorted_paths {
            if rel_path.starts_with("sample/") {
                continue;
            }
            let (subdir, canonical_root, filename, is_book, max_bytes) =
                if let Ok((stem, ext)) = validate_book_relative_path(&rel_path) {
                    (
                        &books_dir,
                        canonical_books_dir.as_deref(),
                        format!("{stem}.{ext}"),
                        true,
                        MAX_BOOK_READ_BYTES,
                    )
                } else if let Ok(stem) = validate_cover_relative_path(&rel_path) {
                    (
                        &covers_dir,
                        canonical_covers_dir.as_deref(),
                        format!("{stem}.webp"),
                        false,
                        MAX_COVER_WRITE_BYTES as u64,
                    )
                } else {
                    missing_files.push(rel_path);
                    continue;
                };

            let Some(root_dir) = canonical_root else {
                missing_files.push(rel_path);
                continue;
            };
            let candidate = subdir.join(&filename);
            let candidate_meta = match fs::symlink_metadata(&candidate) {
                Ok(m) if m.is_file() && !m.file_type().is_symlink() => m,
                _ => {
                    missing_files.push(rel_path);
                    continue;
                }
            };
            let canonical = match fs::canonicalize(&candidate) {
                Ok(c) if c.starts_with(root_dir) => c,
                _ => {
                    missing_files.push(rel_path);
                    continue;
                }
            };
            if candidate_meta.len() > max_bytes {
                return Err(AppError::validation(format!(
                    "El archivo {rel_path} supera el límite máximo permitido para respaldo."
                )));
            }

            zip.start_file(&rel_path, stored_opts)
                .map_err(|_| AppError::io("Error añadiendo archivo al respaldo .zip."))?;
            let mut src_file = File::open(&canonical)
                .map_err(|_| AppError::io("No se pudo leer un archivo de la biblioteca."))?;
            let (sha256, size_bytes, _) = hash_and_copy(&mut src_file, &mut zip, max_bytes, false)?;
            manifest_files.push(BackupManifestFile {
                path: rel_path,
                sha256,
                size_bytes,
            });
            if is_book {
                book_files = book_files.saturating_add(1);
            } else {
                cover_files = cover_files.saturating_add(1);
            }
        }

        let created_at = time::utc_now_iso();
        let counts = BackupCounts {
            book_files,
            cover_files,
            ..base_counts
        };

        let manifest = BackupManifest {
            format: BACKUP_FORMAT_NAME.to_string(),
            format_version: BACKUP_FORMAT_VERSION,
            app_version: app_version.to_string(),
            created_at: created_at.clone(),
            schema_version,
            counts: counts.clone(),
            db_sha256,
            db_size_bytes,
            files: manifest_files,
        };

        let manifest_json = serde_json::to_vec_pretty(&manifest)
            .map_err(|_| AppError::internal("No se pudo serializar manifest.json."))?;
        zip.start_file(MANIFEST_ENTRY_NAME, deflated_opts)
            .map_err(|_| AppError::io("Error añadiendo manifest.json al archivo .zip."))?;
        zip.write_all(&manifest_json)
            .map_err(|_| AppError::io("Error escribiendo manifest.json al archivo .zip."))?;

        let finished_writer = zip
            .finish()
            .map_err(|_| AppError::io("Error finalizando el archivo .zip de respaldo."))?;
        let finished_file = finished_writer
            .into_inner()
            .map_err(|_| AppError::io("Error vaciando el búfer del respaldo .zip."))?;
        finished_file
            .sync_all()
            .map_err(|_| AppError::io("No se pudo sincronizar el respaldo .zip en disco."))?;
        drop(finished_file);

        restrict_file_permissions(&tmp_zip_path);
        ensure_not_symlink(&resolved).map_err(AppError::validation)?;
        retry_fs_op(|| fs::rename(&tmp_zip_path, &resolved))
            .map_err(|_| AppError::io("No se pudo guardar el archivo .zip de respaldo."))?;

        let size_bytes = fs::metadata(&resolved).map(|m| m.len()).unwrap_or(0);
        Ok(FullBackupReport {
            path: strip_windows_verbatim_prefix(&resolved),
            size_bytes,
            created_at,
            app_version: app_version.to_string(),
            schema_version,
            counts,
            missing_files,
        })
    })();

    let _ = retry_fs_op(|| fs::remove_file(&tmp_db_path));
    if result.is_err() {
        let _ = retry_fs_op(|| fs::remove_file(&tmp_zip_path));
    }
    result
}

/// Validates a user-selected backup file (`.zip` or `.db`/`.sqlite`) read-only without mutating
/// the live library, returning metadata and issuing a single-use `restore_token`.
pub fn inspect_backup_file(
    path: &Path,
    pending: &PendingRestoreState,
) -> Result<BackupInspectReport, AppError> {
    reject_unsafe_os_path(path).map_err(AppError::validation)?;
    ensure_not_symlink(path).map_err(AppError::validation)?;
    let meta = fs::symlink_metadata(path)
        .map_err(|_| AppError::io("No se pudo acceder al archivo de respaldo seleccionado."))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(AppError::validation(
            "La ruta seleccionada no es un archivo regular válido.",
        ));
    }

    let file_size = meta.len();
    let kind = detect_backup_kind(path)?;
    let source_filename = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("respaldo")
        .to_string();

    match kind {
        BackupArchiveKind::FullZip => {
            let zip_file = File::open(path)
                .map_err(|_| AppError::io("No se pudo abrir el archivo .zip de respaldo."))?;
            let mut archive = ZipArchive::new(zip_file)
                .map_err(|_| AppError::validation("El archivo .zip de respaldo no es válido."))?;
            let ValidatedZipIndex { manifest, .. } = validate_and_index_zip(&mut archive)?;

            let tmp_db_path =
                std::env::temp_dir().join(format!(".librory_inspect_{}.db", uuid::Uuid::new_v4()));
            let inspect_res = (|| -> Result<(i64, BackupCounts), AppError> {
                let mut db_entry = archive
                    .by_name(DB_ENTRY_NAME)
                    .map_err(|_| AppError::validation("Falta library.db dentro del respaldo."))?;
                let mut out_db = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&tmp_db_path)
                    .map_err(|_| AppError::io("No se pudo extraer library.db temporalmente."))?;
                let (actual_sha, actual_size, header) =
                    hash_and_copy(&mut db_entry, &mut out_db, MAX_DB_BYTES, true)?;
                drop(out_db);
                drop(db_entry);

                if actual_size != manifest.db_size_bytes
                    || !actual_sha.eq_ignore_ascii_case(&manifest.db_sha256)
                {
                    return Err(AppError::validation(
                        "La verificación SHA-256 de library.db no coincide con manifest.json.",
                    ));
                }
                if header.len() < 16 || &header[..16] != SQLITE_MAGIC {
                    return Err(AppError::validation(
                        "library.db dentro del respaldo no tiene una firma SQLite válida.",
                    ));
                }

                let conn = open_readonly_sqlite(&tmp_db_path)?;
                verify_sqlite_quick_check(&conn)?;
                let schema_version = migrations::verify_migration_compatibility(&conn)?;
                let counts = query_db_counts(
                    &conn,
                    manifest.counts.book_files,
                    manifest.counts.cover_files,
                )?;
                Ok((schema_version, counts))
            })();
            let _ = retry_fs_op(|| fs::remove_file(&tmp_db_path));
            let (schema_version, counts) = inspect_res?;

            let mut warnings = Vec::new();
            if schema_version < migrations::latest_schema_version() {
                warnings.push(format!(
                    "Este respaldo usa el esquema v{schema_version} y se migrará automáticamente a v{} al restaurarse.",
                    migrations::latest_schema_version()
                ));
            }

            let restore_token = pending.register(path.to_path_buf(), kind, file_size);
            Ok(BackupInspectReport {
                restore_token,
                source_filename,
                kind,
                size_bytes: file_size,
                created_at: Some(manifest.created_at),
                app_version: Some(manifest.app_version),
                schema_version,
                counts,
                warnings,
            })
        }
        BackupArchiveKind::SqliteOnly => {
            if file_size > MAX_DB_BYTES {
                return Err(AppError::validation(
                    "La base de datos seleccionada supera el tamaño máximo permitido (2 GB).",
                ));
            }
            let conn = open_readonly_sqlite(path)?;
            verify_sqlite_quick_check(&conn)?;
            let schema_version = migrations::verify_migration_compatibility(&conn)?;
            let counts = query_db_counts(&conn, 0, 0)?;

            let mut warnings = vec![
                "Este archivo solo contiene la base de datos SQLite. Los archivos PDF/EPUB y portadas actuales en disco se conservarán sin cambios.".to_string(),
            ];
            if schema_version < migrations::latest_schema_version() {
                warnings.push(format!(
                    "Este respaldo usa el esquema v{schema_version} y se migrará automáticamente a v{} al restaurarse.",
                    migrations::latest_schema_version()
                ));
            }

            let restore_token = pending.register(path.to_path_buf(), kind, file_size);
            Ok(BackupInspectReport {
                restore_token,
                source_filename,
                kind,
                size_bytes: file_size,
                created_at: None,
                app_version: None,
                schema_version,
                counts,
                warnings,
            })
        }
    }
}

fn validate_restored_magic(rel_path: &str, header: &[u8]) -> Result<(), AppError> {
    if let Ok((_, ext)) = validate_book_relative_path(rel_path) {
        let valid = match ext {
            "pdf" => validate_pdf_magic(header),
            "epub" => validate_epub_magic(header),
            _ => false,
        };
        if !valid {
            return Err(AppError::validation(format!(
                "El archivo {rel_path} no coincide con el formato esperado."
            )));
        }
        return Ok(());
    }
    if validate_cover_relative_path(rel_path).is_ok() {
        if !validate_webp_magic(header) {
            return Err(AppError::validation(format!(
                "La portada {rel_path} no tiene un formato WebP válido."
            )));
        }
        return Ok(());
    }
    Err(AppError::validation(
        "Ruta de archivo no permitida en restauración.",
    ))
}

/// Executes a verified restore from a single-use `PendingRestoreEntry`:
/// 1. Saves an automatic pre-restore SQLite safety snapshot (retaining newest 5).
/// 2. Stages and validates all files and the DB inside same-filesystem temp paths.
/// 3. Pre-migrates the staged DB before touching live data.
/// 4. Atomically swaps `library.db` (and `books/` + `covers/` for `.zip`) via `DbPool`.
pub fn restore_backup_from_entry(
    pool: &DbState,
    app_data: &Path,
    app_config: &Path,
    entry: &PendingRestoreEntry,
) -> Result<RestoreReport, AppError> {
    reject_unsafe_os_path(&entry.path).map_err(AppError::validation)?;
    ensure_not_symlink(&entry.path).map_err(AppError::validation)?;
    let meta = fs::symlink_metadata(&entry.path)
        .map_err(|_| AppError::io("No se pudo acceder al archivo de respaldo seleccionado."))?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() != entry.file_size {
        return Err(AppError::validation(
            "El archivo de respaldo cambió después de ser inspeccionado. Vuelve a seleccionarlo.",
        ));
    }

    let current_kind = detect_backup_kind(&entry.path)?;
    if current_kind != entry.kind {
        return Err(AppError::validation(
            "El formato del archivo de respaldo cambió desde la inspección.",
        ));
    }

    fs::create_dir_all(app_config)
        .map_err(|_| AppError::io("No se pudo acceder al directorio de configuración."))?;
    fs::create_dir_all(app_data)
        .map_err(|_| AppError::io("No se pudo acceder al directorio de datos."))?;

    let safety_backup_path = Some(create_safety_backup(pool, app_config)?);

    let run_id = uuid::Uuid::new_v4();
    let staged_db_path = app_config.join(format!(".restore_db_stage_{run_id}.db"));
    let stage_root = app_data.join(format!(".restore_stage_{run_id}"));
    let prev_root = app_data.join(format!(".restore_prev_{run_id}"));
    let staged_books = stage_root.join("books");
    let staged_covers = stage_root.join("covers");

    let cleanup_stage = || {
        remove_wal_sidecars(&staged_db_path);
        let _ = retry_fs_op(|| fs::remove_file(&staged_db_path));
        if stage_root.exists() {
            let _ = retry_fs_op(|| fs::remove_dir_all(&stage_root));
        }
    };

    let restore_res = (|| -> Result<RestoreReport, AppError> {
        let mut book_files = 0u64;
        let mut cover_files = 0u64;

        match entry.kind {
            BackupArchiveKind::FullZip => {
                fs::create_dir_all(&staged_books)
                    .map_err(|_| AppError::io("No se pudo preparar carpeta temporal de libros."))?;
                fs::create_dir_all(&staged_covers).map_err(|_| {
                    AppError::io("No se pudo preparar carpeta temporal de portadas.")
                })?;
                restrict_dir_permissions(&stage_root);
                restrict_dir_permissions(&staged_books);
                restrict_dir_permissions(&staged_covers);

                let zip_file = File::open(&entry.path)
                    .map_err(|_| AppError::io("No se pudo abrir el respaldo .zip."))?;
                let mut archive = ZipArchive::new(zip_file)
                    .map_err(|_| AppError::validation("El respaldo .zip está dañado."))?;
                let ValidatedZipIndex {
                    manifest,
                    files_by_path: manifest_map,
                    ordered_paths,
                } = validate_and_index_zip(&mut archive)?;

                {
                    let mut db_entry = archive.by_name(DB_ENTRY_NAME).map_err(|_| {
                        AppError::validation("Falta library.db dentro del respaldo .zip.")
                    })?;
                    let mut out_db = OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&staged_db_path)
                        .map_err(|_| AppError::io("No se pudo preparar library.db temporal."))?;
                    let (sha, size, header) =
                        hash_and_copy(&mut db_entry, &mut out_db, MAX_DB_BYTES, true)?;
                    out_db
                        .sync_all()
                        .map_err(|_| AppError::io("No se pudo sincronizar library.db temporal."))?;
                    if size != manifest.db_size_bytes
                        || !sha.eq_ignore_ascii_case(&manifest.db_sha256)
                    {
                        return Err(AppError::validation(
                            "La huella SHA-256 de library.db no coincide con manifest.json.",
                        ));
                    }
                    if header.len() < 16 || &header[..16] != SQLITE_MAGIC {
                        return Err(AppError::validation(
                            "library.db no tiene una firma SQLite válida.",
                        ));
                    }
                }
                restrict_file_permissions(&staged_db_path);

                let mut total_bytes_extracted = manifest.db_size_bytes;
                for rel_path in ordered_paths {
                    let expected = manifest_map
                        .get(&rel_path)
                        .ok_or_else(|| AppError::internal("Entrada de manifiesto faltante."))?;
                    let (dest_path, is_book, max_bytes) =
                        if let Ok((stem, ext)) = validate_book_relative_path(&rel_path) {
                            (
                                staged_books.join(format!("{stem}.{ext}")),
                                true,
                                MAX_BOOK_READ_BYTES,
                            )
                        } else if let Ok(stem) = validate_cover_relative_path(&rel_path) {
                            (
                                staged_covers.join(format!("{stem}.webp")),
                                false,
                                MAX_COVER_WRITE_BYTES as u64,
                            )
                        } else {
                            return Err(AppError::validation("Ruta no autorizada en respaldo."));
                        };

                    let mut zip_entry = archive.by_name(&rel_path).map_err(|_| {
                        AppError::validation("No se pudo extraer un archivo del respaldo .zip.")
                    })?;
                    let mut out_file = OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&dest_path)
                        .map_err(|_| AppError::io("No se pudo escribir un archivo restaurado."))?;
                    let (sha, size, header) =
                        hash_and_copy(&mut zip_entry, &mut out_file, max_bytes, true)?;
                    drop(out_file);

                    total_bytes_extracted = total_bytes_extracted.saturating_add(size);
                    if total_bytes_extracted > MAX_TOTAL_RESTORE_BYTES {
                        return Err(AppError::validation(
                            "El respaldo supera el límite máximo permitido para restauración (16 GB).",
                        ));
                    }
                    if size != expected.size_bytes || !sha.eq_ignore_ascii_case(&expected.sha256) {
                        return Err(AppError::validation(format!(
                            "La verificación de integridad falló para {rel_path}."
                        )));
                    }
                    validate_restored_magic(&rel_path, &header)?;
                    restrict_file_permissions(&dest_path);

                    if is_book {
                        book_files = book_files.saturating_add(1);
                    } else {
                        cover_files = cover_files.saturating_add(1);
                    }
                }
            }
            BackupArchiveKind::SqliteOnly => {
                if entry.file_size > MAX_DB_BYTES {
                    return Err(AppError::validation(
                        "La base de datos supera el tamaño máximo permitido (2 GB).",
                    ));
                }
                let mut src_file = File::open(&entry.path)
                    .map_err(|_| AppError::io("No se pudo abrir la base de datos de respaldo."))?;
                let mut out_db = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&staged_db_path)
                    .map_err(|_| AppError::io("No se pudo preparar library.db temporal."))?;
                let (_, _, header) = hash_and_copy(&mut src_file, &mut out_db, MAX_DB_BYTES, true)?;
                out_db
                    .sync_all()
                    .map_err(|_| AppError::io("No se pudo sincronizar library.db temporal."))?;
                if header.len() < 16 || &header[..16] != SQLITE_MAGIC {
                    return Err(AppError::validation(
                        "El archivo seleccionado no es una base de datos SQLite válida.",
                    ));
                }
                restrict_file_permissions(&staged_db_path);
            }
        }

        // Verify staged DB read-only BEFORE running migrations on it.
        {
            let ro_conn = open_readonly_sqlite(&staged_db_path)?;
            verify_sqlite_quick_check(&ro_conn)?;
            let _ = migrations::verify_migration_compatibility(&ro_conn)?;
        }

        // Run migrations & checkpoint staged DB before swapping live pool.
        let counts = {
            let mut rw_conn = Connection::open(&staged_db_path)
                .map_err(|err| AppError::from_sqlite("Error preparando respaldo SQLite", err))?;
            migrations::configure_and_migrate_connection(&mut rw_conn)?;
            let counts = query_db_counts(&rw_conn, book_files, cover_files)?;
            let _ = rw_conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            counts
        };
        remove_wal_sidecars(&staged_db_path);

        if entry.kind == BackupArchiveKind::FullZip {
            let live_books = app_data.join("books");
            let live_covers = app_data.join("covers");
            let prev_books = prev_root.join("books");
            let prev_covers = prev_root.join("covers");

            // Release cached PDF/EPUB file handles before renaming `books/` on Windows.
            epub::evict_all_cached_books();
            book_protocol::evict_all_cached_books();

            pool.replace_database_with_hook(
                &staged_db_path,
                || {
                    epub::evict_all_cached_books();
                    book_protocol::evict_all_cached_books();
                    fs::create_dir_all(&prev_root).map_err(|_| {
                        AppError::io("No se pudo preparar respaldo temporal local.")
                    })?;
                    let mut moved_old_books = false;

                    if live_books.exists() {
                        retry_fs_op(|| fs::rename(&live_books, &prev_books)).map_err(|_| {
                            AppError::io("No se pudo apartar la carpeta actual de libros.")
                        })?;
                        moved_old_books = true;
                    }
                    if retry_fs_op(|| fs::rename(&staged_books, &live_books)).is_err() {
                        if moved_old_books {
                            let _ = retry_fs_op(|| fs::rename(&prev_books, &live_books));
                        }
                        return Err(AppError::io(
                            "No se pudo colocar la carpeta restaurada de libros.",
                        ));
                    }

                    let mut moved_old_covers = false;
                    if live_covers.exists() {
                        if retry_fs_op(|| fs::rename(&live_covers, &prev_covers)).is_err() {
                            let _ = retry_fs_op(|| fs::rename(&live_books, &staged_books));
                            if moved_old_books {
                                let _ = retry_fs_op(|| fs::rename(&prev_books, &live_books));
                            }
                            return Err(AppError::io(
                                "No se pudo apartar la carpeta actual de portadas.",
                            ));
                        }
                        moved_old_covers = true;
                    }
                    if retry_fs_op(|| fs::rename(&staged_covers, &live_covers)).is_err() {
                        if moved_old_covers {
                            let _ = retry_fs_op(|| fs::rename(&prev_covers, &live_covers));
                        }
                        let _ = retry_fs_op(|| fs::rename(&live_books, &staged_books));
                        if moved_old_books {
                            let _ = retry_fs_op(|| fs::rename(&prev_books, &live_books));
                        }
                        return Err(AppError::io(
                            "No se pudo colocar la carpeta restaurada de portadas.",
                        ));
                    }

                    restrict_dir_permissions(&live_books);
                    restrict_dir_permissions(&live_covers);
                    Ok(())
                },
                || {
                    if prev_books.exists() {
                        if live_books.exists() {
                            let _ = retry_fs_op(|| fs::rename(&live_books, &staged_books));
                        }
                        let _ = retry_fs_op(|| fs::rename(&prev_books, &live_books));
                    }
                    if prev_covers.exists() {
                        if live_covers.exists() {
                            let _ = retry_fs_op(|| fs::rename(&live_covers, &staged_covers));
                        }
                        let _ = retry_fs_op(|| fs::rename(&prev_covers, &live_covers));
                    }
                },
            )?;

            if prev_root.exists() {
                let _ = retry_fs_op(|| fs::remove_dir_all(&prev_root));
            }
        } else {
            pool.replace_database_with_hook(&staged_db_path, || Ok(()), || {})?;
        }

        Ok(RestoreReport {
            kind: entry.kind,
            restored_at: time::utc_now_iso(),
            counts,
            safety_backup_path,
        })
    })();

    cleanup_stage();
    if prev_root.exists() && restore_res.is_err() {
        let _ = retry_fs_op(|| fs::remove_dir_all(&prev_root));
    }
    restore_res
}

pub async fn backup_database_service(
    app: tauri::AppHandle,
    pool: DbState,
) -> Result<Option<BackupReport>, AppError> {
    let today = time::utc_now_iso();
    let date_prefix = today.get(..10).unwrap_or("backup");
    let suggested = format!("librory-backup-{date_prefix}.db");

    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("Respaldar base de datos de Librory (SQLite)")
            .set_file_name(&suggested)
            .add_filter("Base de datos SQLite", &["db", "sqlite"])
            .blocking_save_file();

        let Some(file_path) = picked else {
            return Ok(None);
        };
        let target_path = file_path.into_path().map_err(|_| {
            AppError::validation("La ruta seleccionada no es una ruta local válida.")
        })?;

        let report = backup_database_to_path(&pool, &target_path)?;
        Ok(Some(report))
    })
    .await
    .map_err(|_| AppError::internal("Error interno ejecutando el respaldo de la base de datos."))?
}

pub async fn backup_full_library_service(
    app: tauri::AppHandle,
    pool: DbState,
) -> Result<Option<FullBackupReport>, AppError> {
    let today = time::utc_now_iso();
    let date_prefix = today.get(..10).unwrap_or("backup");
    let suggested = format!("librory-full-backup-{date_prefix}.zip");
    let app_version = app.package_info().version.to_string();

    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("Crear respaldo completo de Librory (.zip)")
            .set_file_name(&suggested)
            .add_filter("Respaldo completo de Librory", &["zip"])
            .blocking_save_file();

        let Some(file_path) = picked else {
            return Ok(None);
        };
        let target_path = file_path.into_path().map_err(|_| {
            AppError::validation("La ruta seleccionada no es una ruta local válida.")
        })?;
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| AppError::io("No se pudo resolver el directorio local de datos."))?;

        let report = backup_full_library_to_path(&pool, &app_data, &target_path, &app_version)?;
        Ok(Some(report))
    })
    .await
    .map_err(|_| AppError::internal("Error interno creando el respaldo completo .zip."))?
}

pub async fn pick_and_inspect_backup_service(
    app: tauri::AppHandle,
    pending: PendingRestoreState,
) -> Result<Option<BackupInspectReport>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("Seleccionar respaldo de Librory (.zip o .db)")
            .add_filter("Respaldo de Librory", &["zip", "db", "sqlite"])
            .blocking_pick_file();

        let Some(file_path) = picked else {
            return Ok(None);
        };
        let source_path = file_path.into_path().map_err(|_| {
            AppError::validation("La ruta seleccionada no es una ruta local válida.")
        })?;

        let report = inspect_backup_file(&source_path, &pending)?;
        Ok(Some(report))
    })
    .await
    .map_err(|_| AppError::internal("Error interno inspeccionando el archivo de respaldo."))?
}

pub async fn restore_backup_service(
    app: tauri::AppHandle,
    pool: DbState,
    pending: PendingRestoreState,
    restore_token: String,
) -> Result<RestoreReport, AppError> {
    let entry = pending.consume(&restore_token)?;
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::io("No se pudo resolver el directorio local de datos."))?;
    let app_config = app
        .path()
        .app_config_dir()
        .map_err(|_| AppError::io("No se pudo resolver el directorio local de configuración."))?;

    tauri::async_runtime::spawn_blocking(move || {
        restore_backup_from_entry(&pool, &app_data, &app_config, &entry)
    })
    .await
    .map_err(|_| AppError::internal("Error interno restaurando el respaldo."))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;
    use crate::services::storage::ensure_local_storage_dirs;
    use ts_rs::{Config, TS};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "librory_backup_test_{}_{}",
                label,
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn seed_item_and_files(
        pool: &DbPool,
        books_dir: &Path,
        covers_dir: &Path,
        id: &str,
        title: &str,
        pdf_bytes: &[u8],
        cover_bytes: &[u8],
    ) {
        fs::write(books_dir.join(format!("{id}.pdf")), pdf_bytes).unwrap();
        fs::write(covers_dir.join(format!("{id}.webp")), cover_bytes).unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, status, file_path, cover_path, file_format, file_size)
                 VALUES (?1, ?2, 'Autor', 'reading', ?3, ?4, 'pdf', ?5)",
                rusqlite::params![
                    id,
                    title,
                    format!("books/{id}.pdf"),
                    format!("covers/{id}.webp"),
                    pdf_bytes.len() as i64,
                ],
            )
            .map_err(|e| AppError::from_sqlite("insert item", e))?;
            conn.execute(
                "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color)
                 VALUES (?1, ?2, 'Cita epistemológica clave', 'Nota', 3, 'amber')",
                rusqlite::params![format!("hl-{id}"), id],
            )
            .map_err(|e| AppError::from_sqlite("insert highlight", e))?;
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn backs_up_wal_database_atomically_and_verifies_integrity() {
        let dir = TempDir::new("sqlite_only");
        let src_db = dir.0.join("source.db");
        let dst_db = dir.0.join("snapshot-backup");

        let pool = DbPool::open_file(&src_db, 2).unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, status, file_path, file_format)
                 VALUES ('i1', 'Sistema Respaldo', 'Autor', 'reading', 'books/i1.pdf', 'pdf')",
                [],
            )
            .map_err(|e| AppError::from_sqlite("insert", e))?;
            Ok(())
        })
        .unwrap();

        let report = backup_database_to_path(&pool, &dst_db).unwrap();
        assert!(report.path.ends_with(".db"));
        assert!(report.size_bytes > 0);

        let verify_conn = Connection::open(Path::new(&report.path)).unwrap();
        let title: String = verify_conn
            .query_row("SELECT title FROM items WHERE id = 'i1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(title, "Sistema Respaldo");
        drop(verify_conn);
        pool.shutdown_maintenance();
    }

    #[test]
    fn full_zip_backup_inspect_and_live_restore_round_trips_db_and_files() {
        let dir = TempDir::new("full_roundtrip");
        let app_data = dir.0.join("data");
        let app_config = dir.0.join("config");
        let (books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config).unwrap();
        let pool = DbPool::open_file(&app_config.join("library.db"), 3).unwrap();

        let pdf_orig = b"%PDF-1.7\n%original-payload\n";
        let webp_orig = b"RIFF\x24\x00\x00\x00WEBPVP8 \x00\x00orig";
        seed_item_and_files(
            &pool,
            &books_dir,
            &covers_dir,
            "b1",
            "Libro Original",
            pdf_orig,
            webp_orig,
        );

        // Referenced missing file should be reported without aborting backup.
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, status, file_path, file_format)
                 VALUES ('b-missing', 'Sin Archivo', 'Autor', 'to_read', 'books/b-missing.pdf', 'pdf')",
                [],
            )
            .map_err(|e| AppError::from_sqlite("insert missing", e))?;
            Ok(())
        })
        .unwrap();

        let zip_path = dir.0.join("export-backup");
        let backup_report =
            backup_full_library_to_path(&pool, &app_data, &zip_path, "0.6.0").unwrap();
        assert!(backup_report.path.ends_with(".zip"));
        assert_eq!(backup_report.counts.items, 2);
        assert_eq!(backup_report.counts.highlights, 1);
        assert_eq!(backup_report.counts.book_files, 1);
        assert_eq!(backup_report.counts.cover_files, 1);
        assert_eq!(backup_report.missing_files, vec!["books/b-missing.pdf"]);

        // Verify ZIP compression methods: Stored for DB/PDF/WebP, Deflated for manifest.
        {
            let mut archive = ZipArchive::new(File::open(&backup_report.path).unwrap()).unwrap();
            assert_eq!(
                archive.by_name(DB_ENTRY_NAME).unwrap().compression(),
                CompressionMethod::Stored
            );
            assert_eq!(
                archive.by_name(MANIFEST_ENTRY_NAME).unwrap().compression(),
                CompressionMethod::Deflated
            );
            assert_eq!(
                archive.by_name("books/b1.pdf").unwrap().compression(),
                CompressionMethod::Stored
            );
            assert_eq!(
                archive.by_name("covers/b1.webp").unwrap().compression(),
                CompressionMethod::Stored
            );
        }

        // Mutate live library & disk files before restoring.
        pool.with_write(|conn| {
            conn.execute("DELETE FROM items WHERE id = 'b1'", [])
                .map_err(|e| AppError::from_sqlite("delete", e))?;
            conn.execute(
                "INSERT INTO items (id, title, author, status, file_path, file_format)
                 VALUES ('new-only', 'Temporal', 'Autor', 'inbox', 'books/new-only.pdf', 'pdf')",
                [],
            )
            .map_err(|e| AppError::from_sqlite("insert", e))?;
            Ok(())
        })
        .unwrap();
        let _ = fs::remove_file(books_dir.join("b1.pdf"));
        let _ = fs::remove_file(covers_dir.join("b1.webp"));
        fs::write(books_dir.join("new-only.pdf"), b"%PDF-1.7\ntemp").unwrap();

        let pending = PendingRestoreState::default();
        let inspect = inspect_backup_file(Path::new(&backup_report.path), &pending).unwrap();
        assert_eq!(inspect.kind, BackupArchiveKind::FullZip);
        assert_eq!(inspect.counts.items, 2);
        assert_eq!(inspect.counts.book_files, 1);
        assert_eq!(inspect.counts.cover_files, 1);

        // Single-use token check: consume works once, replay fails.
        let entry = pending.consume(&inspect.restore_token).unwrap();
        assert!(pending.consume(&inspect.restore_token).is_err());

        let restore_report =
            restore_backup_from_entry(&pool, &app_data, &app_config, &entry).unwrap();
        assert_eq!(restore_report.kind, BackupArchiveKind::FullZip);
        assert_eq!(restore_report.counts.items, 2);
        assert!(restore_report.safety_backup_path.is_some());
        assert!(Path::new(restore_report.safety_backup_path.as_ref().unwrap()).exists());

        // Verify DB rows, FTS5, and disk files are fully restored.
        pool.with_read(|conn| {
            let title: String = conn
                .query_row("SELECT title FROM items WHERE id = 'b1'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(title, "Libro Original");
            let temp_exists: i64 = conn
                .query_row("SELECT COUNT(*) FROM items WHERE id = 'new-only'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(temp_exists, 0);
            let fts_hits: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM highlights_fts WHERE highlights_fts MATCH '\"epistemologica\"*'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(fts_hits, 1);
            Ok(())
        })
        .unwrap();
        assert_eq!(fs::read(books_dir.join("b1.pdf")).unwrap(), pdf_orig);
        assert_eq!(fs::read(covers_dir.join("b1.webp")).unwrap(), webp_orig);
        assert!(!books_dir.join("new-only.pdf").exists());

        // Safety backup pruning: running 6 restores retains at most MAX_SAFETY_BACKUPS (5).
        for _ in 0..6 {
            create_safety_backup(&pool, &app_config).unwrap();
        }
        let retained = fs::read_dir(app_config.join("backups"))
            .unwrap()
            .flatten()
            .filter(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                n.starts_with("pre-restore-") && n.ends_with(".db")
            })
            .count();
        assert!(retained <= MAX_SAFETY_BACKUPS);

        pool.shutdown_maintenance();
    }

    #[test]
    fn sqlite_only_restore_preserves_existing_books_and_covers() {
        let dir = TempDir::new("sqlite_preserve");
        let app_data = dir.0.join("data");
        let app_config = dir.0.join("config");
        let (books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config).unwrap();
        let pool = DbPool::open_file(&app_config.join("library.db"), 2).unwrap();

        let pdf_bytes = b"%PDF-1.7\nkeep-me";
        let webp_bytes = b"RIFF\x24\x00\x00\x00WEBPVP8 \x00\x00keep";
        seed_item_and_files(
            &pool,
            &books_dir,
            &covers_dir,
            "k1",
            "Antes",
            pdf_bytes,
            webp_bytes,
        );

        let snap = backup_database_to_path(&pool, &dir.0.join("snap.db")).unwrap();

        pool.with_write(|conn| {
            conn.execute("UPDATE items SET title = 'Después' WHERE id = 'k1'", [])
                .map_err(|e| AppError::from_sqlite("update", e))?;
            Ok(())
        })
        .unwrap();

        let pending = PendingRestoreState::default();
        let inspect = inspect_backup_file(Path::new(&snap.path), &pending).unwrap();
        assert_eq!(inspect.kind, BackupArchiveKind::SqliteOnly);
        assert!(!inspect.warnings.is_empty());

        let entry = pending.consume(&inspect.restore_token).unwrap();
        restore_backup_from_entry(&pool, &app_data, &app_config, &entry).unwrap();

        pool.with_read(|conn| {
            let title: String = conn
                .query_row("SELECT title FROM items WHERE id = 'k1'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(title, "Antes");
            Ok(())
        })
        .unwrap();
        assert_eq!(fs::read(books_dir.join("k1.pdf")).unwrap(), pdf_bytes);
        assert_eq!(fs::read(covers_dir.join("k1.webp")).unwrap(), webp_bytes);
        pool.shutdown_maintenance();
    }

    #[test]
    fn rejects_malicious_or_corrupted_backups() {
        let dir = TempDir::new("security");
        let app_data = dir.0.join("data");
        let app_config = dir.0.join("config");
        let (books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config).unwrap();
        let pool = DbPool::open_file(&app_config.join("library.db"), 2).unwrap();
        let pending = PendingRestoreState::default();

        // 1. Non-SQLite / non-ZIP file
        let junk_path = dir.0.join("not-a-backup.zip");
        fs::write(&junk_path, b"hello world").unwrap();
        assert!(inspect_backup_file(&junk_path, &pending).is_err());

        // 2. Zip Slip entry
        let slip_zip = dir.0.join("slip.zip");
        {
            let mut z = ZipWriter::new(File::create(&slip_zip).unwrap());
            z.start_file("../evil.txt", SimpleFileOptions::default())
                .unwrap();
            z.write_all(b"evil").unwrap();
            z.finish().unwrap();
        }
        assert!(inspect_backup_file(&slip_zip, &pending).is_err());

        // 3. Disallowed SVG / EXE entry
        let svg_zip = dir.0.join("svg.zip");
        {
            let mut z = ZipWriter::new(File::create(&svg_zip).unwrap());
            z.start_file("covers/a.svg", SimpleFileOptions::default())
                .unwrap();
            z.write_all(b"<svg/>").unwrap();
            z.finish().unwrap();
        }
        assert!(inspect_backup_file(&svg_zip, &pending).is_err());

        // 4. Future schema version in SQLite DB
        let future_db = dir.0.join("future.db");
        let snap = backup_database_to_path(&pool, &future_db).unwrap();
        {
            let conn = Connection::open(&snap.path).unwrap();
            conn.execute(
                "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
                 VALUES (999, 'future_migration', 1, X'00', 0)",
                [],
            )
            .unwrap();
        }
        let err = inspect_backup_file(Path::new(&snap.path), &pending).unwrap_err();
        assert!(err.message.contains("v999"));

        // 5. Checksum mismatch & fake PDF magic inside full zip
        seed_item_and_files(
            &pool,
            &books_dir,
            &covers_dir,
            "fake1",
            "Fake",
            b"MZ\x90\x00not-a-pdf",
            b"RIFF\x24\x00\x00\x00WEBPVP8 \x00\x00ok",
        );
        let fake_zip = dir.0.join("fake-pdf.zip");
        let report = backup_full_library_to_path(&pool, &app_data, &fake_zip, "0.6.0").unwrap();
        let inspect = inspect_backup_file(Path::new(&report.path), &pending).unwrap();
        let entry = pending.consume(&inspect.restore_token).unwrap();
        assert!(restore_backup_from_entry(&pool, &app_data, &app_config, &entry).is_err());

        // 6. Tampered DB checksum in manifest
        let tampered_zip = dir.0.join("tampered.zip");
        {
            let mut src = ZipArchive::new(File::open(&report.path).unwrap()).unwrap();
            let mut dst = ZipWriter::new(File::create(&tampered_zip).unwrap());
            for i in 0..src.len() {
                let mut f = src.by_index(i).unwrap();
                let name = f.name().unwrap().to_string();
                let mut data = Vec::new();
                f.read_to_end(&mut data).unwrap();
                if name == MANIFEST_ENTRY_NAME {
                    let mut m: BackupManifest = serde_json::from_slice(&data).unwrap();
                    m.db_sha256 = "0".repeat(64);
                    data = serde_json::to_vec(&m).unwrap();
                }
                dst.start_file(name, SimpleFileOptions::default()).unwrap();
                dst.write_all(&data).unwrap();
            }
            dst.finish().unwrap();
        }
        assert!(inspect_backup_file(&tampered_zip, &pending).is_err());

        // 7. Invalid token rejected
        assert!(pending.consume("non-existent-token").is_err());

        pool.shutdown_maintenance();
    }

    #[test]
    fn ts_rs_backup_dto_declarations_compile() {
        let cfg = Config::default().with_large_int("number");
        for decl in [
            BackupCounts::decl(&cfg),
            FullBackupReport::decl(&cfg),
            BackupArchiveKind::decl(&cfg),
            BackupInspectReport::decl(&cfg),
            RestoreReport::decl(&cfg),
        ] {
            assert!(!decl.is_empty());
        }
        assert!(BackupInspectReport::decl(&cfg).contains("restoreToken: string"));
        assert!(FullBackupReport::decl(&cfg).contains("missingFiles: Array<string>"));
    }
}
