use crate::db::dto::GcReport;
use crate::db::DbState;
use crate::error::AppError;
use crate::validation::{
    ensure_not_symlink, ensure_within_dir, reject_unsafe_os_path, strip_windows_verbatim_prefix,
    validate_book_relative_path, validate_cover_relative_path, validate_epub_magic,
    validate_external_http_url, validate_item_id, validate_pdf_magic, validate_raster_image_magic,
    validate_webp_container,
};
use serde::Serialize;
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, SystemTime};
use tauri::Manager;

pub const MAX_BOOK_READ_BYTES: u64 = 256 * 1024 * 1024; // 256 MiB
pub const MAX_COVER_WRITE_BYTES: usize = 5 * 1024 * 1024; // 5 MiB
pub const MAX_USER_COVER_READ_BYTES: u64 = 15 * 1024 * 1024; // 15 MiB
pub(crate) const MAX_CONCURRENT_BOOK_READS: usize = 4;
pub(crate) const MAX_CONCURRENT_PROTOCOL_READS: usize = 16;
pub(crate) const MAX_CONCURRENT_COVER_WRITES: usize = 4;
const BOOK_READ_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(15);
const PROTOCOL_READ_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(10);
const COVER_WRITE_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(10);

pub(crate) struct ConcurrencyLimiter {
    active: Mutex<usize>,
    cvar: Condvar,
    max: usize,
}

pub(crate) struct ConcurrencyPermit<'a> {
    limiter: &'a ConcurrencyLimiter,
}

impl Drop for ConcurrencyPermit<'_> {
    fn drop(&mut self) {
        let mut active = self
            .limiter
            .active
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *active = active.saturating_sub(1);
        self.limiter.cvar.notify_one();
    }
}

impl ConcurrencyLimiter {
    pub(crate) const fn new(max: usize) -> Self {
        Self {
            active: Mutex::new(0),
            cvar: Condvar::new(),
            max,
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn try_acquire(&self) -> Option<ConcurrencyPermit<'_>> {
        let mut active = self.active.lock().unwrap_or_else(|p| p.into_inner());
        if *active >= self.max {
            return None;
        }
        *active += 1;
        Some(ConcurrencyPermit { limiter: self })
    }

    pub(crate) fn acquire_timeout(&self, timeout: Duration) -> Option<ConcurrencyPermit<'_>> {
        let deadline = std::time::Instant::now() + timeout;
        let mut active = self.active.lock().unwrap_or_else(|p| p.into_inner());
        while *active >= self.max {
            let now = std::time::Instant::now();
            if now >= deadline {
                return None;
            }
            let (next, wait_res) = self
                .cvar
                .wait_timeout(active, deadline - now)
                .unwrap_or_else(|p| p.into_inner());
            active = next;
            if wait_res.timed_out() && *active >= self.max {
                return None;
            }
        }
        *active += 1;
        Some(ConcurrencyPermit { limiter: self })
    }
}

static BOOK_READ_LIMITER: ConcurrencyLimiter = ConcurrencyLimiter::new(MAX_CONCURRENT_BOOK_READS);
static PROTOCOL_READ_LIMITER: ConcurrencyLimiter =
    ConcurrencyLimiter::new(MAX_CONCURRENT_PROTOCOL_READS);
static COVER_WRITE_LIMITER: ConcurrencyLimiter =
    ConcurrencyLimiter::new(MAX_CONCURRENT_COVER_WRITES);

pub(crate) fn acquire_book_read_permit() -> Option<ConcurrencyPermit<'static>> {
    BOOK_READ_LIMITER.acquire_timeout(BOOK_READ_ACQUIRE_TIMEOUT)
}

pub(crate) fn acquire_protocol_read_permit() -> Option<ConcurrencyPermit<'static>> {
    PROTOCOL_READ_LIMITER.acquire_timeout(PROTOCOL_READ_ACQUIRE_TIMEOUT)
}

pub(crate) fn acquire_cover_write_permit() -> Option<ConcurrencyPermit<'static>> {
    COVER_WRITE_LIMITER.acquire_timeout(COVER_WRITE_ACQUIRE_TIMEOUT)
}

/// Creates a new file exclusively (`create_new`), applying mode `0o600` at creation time on Unix.
pub(crate) fn open_new_private_file(path: &Path) -> std::io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

/// Opens an existing regular file read-only after verifying it is not a symlink and matches
/// pre-open metadata (best-effort TOCTOU mitigation without external `libc` dependency).
pub(crate) fn open_readonly_no_follow(path: &Path) -> std::io::Result<File> {
    let pre_meta = fs::symlink_metadata(path)?;
    if pre_meta.file_type().is_symlink() || !pre_meta.is_file() {
        return Err(std::io::Error::new(
            ErrorKind::InvalidInput,
            "El destino no es un archivo regular.",
        ));
    }
    let file = OpenOptions::new().read(true).open(path)?;
    let post_meta = file.metadata()?;
    if !post_meta.is_file() {
        return Err(std::io::Error::new(
            ErrorKind::InvalidInput,
            "El destino abierto no es un archivo regular.",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if pre_meta.dev() != post_meta.dev() || pre_meta.ino() != post_meta.ino() {
            return Err(std::io::Error::new(
                ErrorKind::InvalidInput,
                "El archivo cambió durante la apertura.",
            ));
        }
    }
    #[cfg(windows)]
    {
        if pre_meta.len() != post_meta.len()
            || file_mtime_nanos(&pre_meta) != file_mtime_nanos(&post_meta)
        {
            return Err(std::io::Error::new(
                ErrorKind::InvalidInput,
                "El archivo cambió durante la apertura.",
            ));
        }
    }
    Ok(file)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StorageDiagnostics {
    pub app_data_path: String,
    pub books_path: String,
    pub covers_path: String,
    pub db_expected_path: String,
    pub books_ready: bool,
    pub covers_ready: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StorageUsageReport {
    pub app_data_path: String,
    pub app_config_path: String,
    pub db_path: String,
    pub books_path: String,
    pub covers_path: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub db_bytes: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub books_bytes: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub covers_bytes: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub safety_backups_bytes: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub total_bytes: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub books_file_count: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub covers_file_count: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub safety_backups_count: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub schema_version: i64,
    pub journal_mode: String,
    pub quick_check_ok: bool,
}

#[cfg(unix)]
pub fn restrict_dir_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
}

#[cfg(not(unix))]
pub fn restrict_dir_permissions(_path: &Path) {}

#[cfg(unix)]
pub fn restrict_file_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
pub fn restrict_file_permissions(_path: &Path) {}

#[cfg(windows)]
fn is_windows_sharing_violation(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(5 | 32 | 33))
}

#[cfg(not(windows))]
fn is_windows_sharing_violation(_err: &std::io::Error) -> bool {
    false
}

fn is_transient_fs_lock(err: &std::io::Error) -> bool {
    err.kind() == ErrorKind::PermissionDenied || is_windows_sharing_violation(err)
}

/// Retries transient Windows sharing-violation / AV file locks with bounded backoff (`20..160 ms`).
pub fn retry_fs_op<T, F>(mut op: F) -> std::io::Result<T>
where
    F: FnMut() -> std::io::Result<T>,
{
    const BACKOFF_MS: [u64; 4] = [20, 40, 80, 160];
    let mut attempt = 0usize;
    loop {
        match op() {
            Ok(v) => return Ok(v),
            Err(err) if attempt < BACKOFF_MS.len() && is_transient_fs_lock(&err) => {
                std::thread::sleep(Duration::from_millis(BACKOFF_MS[attempt]));
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

pub fn ensure_local_storage_dirs(
    app_data: &Path,
    app_config: &Path,
) -> Result<(PathBuf, PathBuf), String> {
    fs::create_dir_all(app_data)
        .map_err(|_| "No se pudo crear la carpeta local de datos.".to_string())?;
    restrict_dir_permissions(app_data);

    let books_dir = app_data.join("books");
    fs::create_dir_all(&books_dir)
        .map_err(|_| "No se pudo crear la carpeta local de libros.".to_string())?;
    restrict_dir_permissions(&books_dir);

    let covers_dir = app_data.join("covers");
    fs::create_dir_all(&covers_dir)
        .map_err(|_| "No se pudo crear la carpeta local de portadas.".to_string())?;
    restrict_dir_permissions(&covers_dir);

    fs::create_dir_all(app_config)
        .map_err(|_| "No se pudo crear la carpeta local de configuración.".to_string())?;
    restrict_dir_permissions(app_config);

    Ok((books_dir, covers_dir))
}

pub fn ensure_local_storage(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let app_data = app.path().app_data_dir()?;
    let app_config = app.path().app_config_dir()?;
    ensure_local_storage_dirs(&app_data, &app_config)?;
    Ok(())
}

/// Normalizes a filesystem path into a consistent cache key for handle/session LRU lookup and eviction.
pub(crate) fn normalize_path_cache_key(path: &Path) -> String {
    let stripped = strip_windows_verbatim_prefix(path);
    #[cfg(windows)]
    {
        stripped.replace('/', "\\").to_lowercase()
    }
    #[cfg(not(windows))]
    {
        stripped
    }
}

pub(crate) fn file_mtime_nanos(meta: &fs::Metadata) -> Option<u128> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
}

fn sum_dir_regular_files(dir: &Path) -> (u64, u64) {
    if !dir.is_dir() {
        return (0, 0);
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut count = 0u64;
    let mut bytes = 0u64;
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() || !file_type.is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        count = count.saturating_add(1);
        bytes = bytes.saturating_add(meta.len());
    }
    (count, bytes)
}

fn file_len_if_regular(path: &Path) -> u64 {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => meta.len(),
        _ => 0,
    }
}

/// Computes local storage footprint and read-only SQLite health diagnostics.
pub fn compute_storage_usage(
    db: &DbState,
    app_data: &Path,
    app_config: &Path,
) -> Result<StorageUsageReport, AppError> {
    let (books_dir, covers_dir) =
        ensure_local_storage_dirs(app_data, app_config).map_err(AppError::io)?;
    let backups_dir = app_config.join("backups");
    let db_path = app_config.join("library.db");
    let db_wal = app_config.join("library.db-wal");
    let db_shm = app_config.join("library.db-shm");

    let db_bytes = file_len_if_regular(&db_path)
        .saturating_add(file_len_if_regular(&db_wal))
        .saturating_add(file_len_if_regular(&db_shm));
    let (books_file_count, books_bytes) = sum_dir_regular_files(&books_dir);
    let (covers_file_count, covers_bytes) = sum_dir_regular_files(&covers_dir);
    let (safety_backups_count, safety_backups_bytes) = sum_dir_regular_files(&backups_dir);
    let total_bytes = db_bytes
        .saturating_add(books_bytes)
        .saturating_add(covers_bytes)
        .saturating_add(safety_backups_bytes);

    let (schema_version, journal_mode, quick_check_ok) = db.with_read(|conn| {
        let schema_version: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations WHERE success = 1",
                [],
                |r| r.get(0),
            )
            .map_err(|err| AppError::from_sqlite("Error consultando versión de esquema", err))?;
        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .map_err(|err| AppError::from_sqlite("Error consultando modo journal", err))?;
        let check: String = conn
            .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))
            .map_err(|err| AppError::from_sqlite("Error ejecutando quick_check", err))?;
        Ok((
            schema_version,
            journal_mode,
            check.eq_ignore_ascii_case("ok"),
        ))
    })?;

    Ok(StorageUsageReport {
        app_data_path: strip_windows_verbatim_prefix(app_data),
        app_config_path: strip_windows_verbatim_prefix(app_config),
        db_path: strip_windows_verbatim_prefix(&db_path),
        books_path: strip_windows_verbatim_prefix(&books_dir),
        covers_path: strip_windows_verbatim_prefix(&covers_dir),
        db_bytes,
        books_bytes,
        covers_bytes,
        safety_backups_bytes,
        total_bytes,
        books_file_count,
        covers_file_count,
        safety_backups_count,
        schema_version,
        journal_mode,
        quick_check_ok,
    })
}

pub fn open_data_directory_sync(app: &tauri::AppHandle) -> Result<(), AppError> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::io("No se pudo resolver el directorio local de datos."))?;
    let app_config = app
        .path()
        .app_config_dir()
        .map_err(|_| AppError::io("No se pudo resolver el directorio local de configuración."))?;
    let _ = ensure_local_storage_dirs(&app_data, &app_config).map_err(AppError::io)?;
    let canonical = fs::canonicalize(&app_data)
        .map_err(|_| AppError::io("No se pudo resolver la carpeta local de datos."))?;
    reject_unsafe_os_path(&canonical).map_err(AppError::validation)?;
    let open_target = strip_windows_verbatim_prefix(&canonical);

    open::that_detached(&open_target)
        .map_err(|_| AppError::io("No se pudo abrir la carpeta de datos en el explorador."))
}

pub fn get_storage_diagnostics(app: &tauri::AppHandle) -> Result<StorageDiagnostics, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| "No se pudo resolver el directorio de datos local.".to_string())?;
    let app_config = app
        .path()
        .app_config_dir()
        .map_err(|_| "No se pudo resolver el directorio de configuración local.".to_string())?;

    let (books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config)?;

    Ok(StorageDiagnostics {
        app_data_path: strip_windows_verbatim_prefix(&app_data),
        books_path: strip_windows_verbatim_prefix(&books_dir),
        covers_path: strip_windows_verbatim_prefix(&covers_dir),
        db_expected_path: strip_windows_verbatim_prefix(&app_config.join("library.db")),
        books_ready: books_dir.is_dir(),
        covers_ready: covers_dir.is_dir(),
    })
}

pub fn read_book_file_from_dir(books_dir: &Path, relative_path: &str) -> Result<Vec<u8>, String> {
    let _permit = acquire_book_read_permit().ok_or_else(|| {
        "Demasiadas lecturas concurrentes de libros. Reintenta en unos instantes.".to_string()
    })?;
    let (stem, ext) = validate_book_relative_path(relative_path)?;
    let candidate = books_dir.join(format!("{stem}.{ext}"));

    ensure_not_symlink(&candidate)?;
    let canonical = ensure_within_dir(books_dir, &candidate)?;
    let meta = fs::symlink_metadata(&canonical)
        .map_err(|_| "No se pudo acceder al libro local.".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("El recurso solicitado no es un archivo regular válido.".to_string());
    }
    if meta.len() > MAX_BOOK_READ_BYTES {
        return Err(
            "El archivo supera el límite máximo permitido para lectura integrada (256 MB)."
                .to_string(),
        );
    }

    let file = open_readonly_no_follow(&canonical)
        .map_err(|_| "No se pudo abrir el libro local.".to_string())?;
    let file_meta = file
        .metadata()
        .map_err(|_| "No se pudo inspeccionar el libro local.".to_string())?;
    if !file_meta.is_file() {
        return Err("El recurso solicitado no es un archivo regular válido.".to_string());
    }
    let file_len = file_meta.len();
    if file_len > MAX_BOOK_READ_BYTES {
        return Err(
            "El archivo supera el límite máximo permitido para lectura integrada (256 MB)."
                .to_string(),
        );
    }

    let mut bytes = Vec::with_capacity((file_len as usize).saturating_add(1));
    file.take(MAX_BOOK_READ_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Error leyendo el archivo local.".to_string())?;
    if bytes.len() as u64 > MAX_BOOK_READ_BYTES {
        return Err("El archivo supera el límite máximo permitido (256 MB).".to_string());
    }

    Ok(bytes)
}

pub fn read_cover_file_from_dir(covers_dir: &Path, relative_path: &str) -> Result<Vec<u8>, String> {
    let stem = validate_cover_relative_path(relative_path)?;
    ensure_not_symlink(covers_dir)?;
    let candidate = covers_dir.join(format!("{stem}.webp"));
    ensure_not_symlink(&candidate)?;
    if !candidate.exists() {
        return Ok(Vec::new());
    }

    let canonical = ensure_within_dir(covers_dir, &candidate)?;
    let meta = fs::symlink_metadata(&canonical)
        .map_err(|_| "No se pudo acceder a la portada local.".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("La portada solicitada no es un archivo regular válido.".to_string());
    }
    let max_bytes = MAX_COVER_WRITE_BYTES as u64;
    if meta.len() > max_bytes {
        return Err("La portada local supera el tamaño máximo permitido (5 MB).".to_string());
    }

    let file = open_readonly_no_follow(&canonical)
        .map_err(|_| "No se pudo abrir la portada local.".to_string())?;
    let mut bytes = Vec::with_capacity((meta.len() as usize).saturating_add(1));
    file.take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Error leyendo la portada local.".to_string())?;
    if bytes.len() as u64 > max_bytes {
        return Err("La portada local supera el tamaño máximo permitido (5 MB).".to_string());
    }
    if !validate_webp_container(&bytes) {
        return Err("La portada local no tiene un formato WebP válido.".to_string());
    }
    Ok(bytes)
}

pub fn read_validated_user_cover_image(canonical_path: &Path) -> Result<Vec<u8>, String> {
    reject_unsafe_os_path(canonical_path)?;
    ensure_not_symlink(canonical_path)?;
    let meta = fs::symlink_metadata(canonical_path)
        .map_err(|_| "No se pudo acceder a la imagen seleccionada.".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("La ruta seleccionada no corresponde a una imagen válida.".to_string());
    }
    if meta.len() == 0 {
        return Err("La imagen seleccionada está vacía.".to_string());
    }
    if meta.len() > MAX_USER_COVER_READ_BYTES {
        return Err("La imagen supera el tamaño máximo permitido (15 MB).".to_string());
    }

    let file = open_readonly_no_follow(canonical_path)
        .map_err(|_| "No se pudo abrir la imagen seleccionada.".to_string())?;
    let mut bytes = Vec::with_capacity((meta.len() as usize).saturating_add(1));
    file.take(MAX_USER_COVER_READ_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Error leyendo la imagen seleccionada.".to_string())?;
    if bytes.is_empty() {
        return Err("La imagen seleccionada está vacía.".to_string());
    }
    if bytes.len() as u64 > MAX_USER_COVER_READ_BYTES {
        return Err("La imagen supera el tamaño máximo permitido (15 MB).".to_string());
    }
    if !validate_raster_image_magic(&bytes) {
        return Err("Formato de imagen no válido. Usa PNG, JPG o WebP.".to_string());
    }
    Ok(bytes)
}

pub fn validate_cover_payload(item_id: &str, bytes: &[u8]) -> Result<(), String> {
    validate_item_id(item_id)?;
    if bytes.is_empty() || bytes.len() > MAX_COVER_WRITE_BYTES {
        return Err("La portada excede el tamaño máximo permitido (5 MB).".to_string());
    }
    if !validate_webp_container(bytes) {
        return Err("La portada debe tener formato WebP válido.".to_string());
    }
    Ok(())
}

pub fn write_cover_webp_in_dir(
    covers_dir: &Path,
    item_id: &str,
    bytes: &[u8],
) -> Result<String, String> {
    validate_cover_payload(item_id, bytes)?;
    ensure_not_symlink(covers_dir)?;
    fs::create_dir_all(covers_dir)
        .map_err(|_| "No se pudo crear la carpeta de portadas.".to_string())?;
    ensure_not_symlink(covers_dir)?;
    restrict_dir_permissions(covers_dir);

    let target = covers_dir.join(format!("{item_id}.webp"));
    ensure_not_symlink(&target)?;

    let tmp_name = format!(".tmp_{}_{}.part", item_id, uuid::Uuid::new_v4());
    let tmp_path = covers_dir.join(tmp_name);
    let write_result = (|| -> Result<(), String> {
        let mut tmp_file = open_new_private_file(&tmp_path)
            .map_err(|_| "No se pudo crear el archivo temporal de portada.".to_string())?;
        tmp_file
            .write_all(bytes)
            .map_err(|_| "No se pudo escribir la portada.".to_string())?;
        tmp_file
            .sync_all()
            .map_err(|_| "No se pudo sincronizar la portada en disco.".to_string())?;
        drop(tmp_file);
        restrict_file_permissions(&tmp_path);

        ensure_not_symlink(&target)?;
        retry_fs_op(|| fs::rename(&tmp_path, &target))
            .map_err(|_| "No se pudo guardar la portada en la biblioteca.".to_string())?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = retry_fs_op(|| fs::remove_file(&tmp_path));
    }
    write_result?;

    Ok(format!("covers/{item_id}.webp"))
}

pub fn remove_stored_file_checked(app_data: &Path, relative_path: &str) -> Result<bool, AppError> {
    if relative_path.starts_with("sample/") {
        return Ok(false);
    }
    let (subdir, filename) = if let Ok((stem, ext)) = validate_book_relative_path(relative_path) {
        (app_data.join("books"), format!("{stem}.{ext}"))
    } else if let Ok(stem) = validate_cover_relative_path(relative_path) {
        (app_data.join("covers"), format!("{stem}.webp"))
    } else {
        return Err(AppError::validation(
            "Ruta de almacenamiento no autorizada para eliminación.",
        ));
    };

    let candidate = subdir.join(filename);
    if !candidate.exists() {
        return Ok(false);
    }
    ensure_not_symlink(&candidate).map_err(AppError::validation)?;
    let canonical = ensure_within_dir(&subdir, &candidate).map_err(AppError::validation)?;
    match retry_fs_op(|| fs::remove_file(&canonical)) {
        Ok(()) => Ok(true),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
        Err(_) => Err(AppError::io(
            "No se pudo eliminar el archivo local en disco.",
        )),
    }
}

/// Removes unreferenced files in `books/` and `covers/` older than `min_age_secs`
/// (reaping leaked temp files or files locked at DB deletion time).
pub fn gc_orphan_files_in_dir(
    app_data: &Path,
    referenced_paths: &HashSet<String>,
    min_age_secs: u64,
) -> Result<GcReport, AppError> {
    let mut report = GcReport {
        scanned_files: 0,
        removed_files: 0,
        freed_bytes: 0,
        failed_files: 0,
    };
    let now = SystemTime::now();
    let min_age = Duration::from_secs(min_age_secs);

    for folder_name in ["books", "covers"] {
        let dir = app_data.join(folder_name);
        if !dir.is_dir() {
            continue;
        }
        let Ok(canonical_dir) = fs::canonicalize(&dir) else {
            continue;
        };
        let entries = match fs::read_dir(&dir) {
            Ok(iter) => iter,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() || !file_type.is_file() {
                continue;
            }
            let file_name_os = entry.file_name();
            let Some(file_name) = file_name_os.to_str() else {
                continue;
            };
            report.scanned_files = report.scanned_files.saturating_add(1);

            let rel_path = format!("{folder_name}/{file_name}");
            if referenced_paths.contains(&rel_path) {
                continue;
            }

            // Respect grace period so in-flight imports or cover writes are never collected.
            let mut cached_len: Option<u64> = None;
            if min_age_secs > 0 {
                if let Ok(meta) = entry.metadata() {
                    cached_len = Some(meta.len());
                    if let Ok(modified) = meta.modified() {
                        if now.duration_since(modified).unwrap_or_default() < min_age {
                            continue;
                        }
                    }
                }
            }

            let path = entry.path();
            let Ok(canonical_path) = fs::canonicalize(&path) else {
                continue;
            };
            if !canonical_path.starts_with(&canonical_dir) {
                continue;
            }
            let file_len = cached_len
                .or_else(|| entry.metadata().ok().map(|m| m.len()))
                .unwrap_or(0);
            if folder_name == "books" {
                crate::services::epub::evict_cached_book(&canonical_path);
                crate::services::book_protocol::evict_cached_book(&canonical_path);
            }
            match retry_fs_op(|| fs::remove_file(&canonical_path)) {
                Ok(()) => {
                    report.removed_files = report.removed_files.saturating_add(1);
                    report.freed_bytes = report.freed_bytes.saturating_add(file_len);
                }
                Err(err) if err.kind() == ErrorKind::NotFound => {}
                Err(_) => {
                    report.failed_files = report.failed_files.saturating_add(1);
                }
            }
        }
    }

    Ok(report)
}

pub fn validate_stored_book_for_open(
    books_dir: &Path,
    relative_path: &str,
) -> Result<PathBuf, String> {
    let (stem, ext) = validate_book_relative_path(relative_path)?;
    let candidate = books_dir.join(format!("{stem}.{ext}"));

    ensure_not_symlink(&candidate)?;
    let canonical = ensure_within_dir(books_dir, &candidate)?;
    let meta = fs::symlink_metadata(&canonical)
        .map_err(|_| "No se encontró el archivo del libro.".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("La ruta del libro no corresponde a un archivo válido.".to_string());
    }

    let mut header = [0u8; 1024];
    let mut file = open_readonly_no_follow(&canonical)
        .map_err(|_| "No se pudo leer el archivo del libro.".to_string())?;
    let mut n = 0usize;
    while n < header.len() {
        match file.read(&mut header[n..]) {
            Ok(0) => break,
            Ok(read_bytes) => n += read_bytes,
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err("No se pudo validar el archivo del libro.".to_string()),
        }
    }
    let valid_magic = match ext {
        "pdf" => validate_pdf_magic(&header[..n]),
        "epub" => validate_epub_magic(&header[..n]),
        _ => false,
    };
    if !valid_magic {
        return Err(
            "El archivo almacenado no coincide con la firma de formato esperada.".to_string(),
        );
    }

    Ok(canonical)
}

pub fn open_stored_book_sync(app: &tauri::AppHandle, relative_path: &str) -> Result<(), String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
    let books_dir = app_data.join("books");
    let canonical = validate_stored_book_for_open(&books_dir, relative_path)?;
    reject_unsafe_os_path(&canonical)?;
    let open_target = strip_windows_verbatim_prefix(&canonical);

    open::that_detached(&open_target)
        .map_err(|_| "No se pudo abrir el libro en la aplicación externa.".to_string())
}

fn reveal_path_in_file_manager(canonical: &Path, reveal_target: &str) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        let _ = canonical;
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{reveal_target}"))
            .spawn()?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let _ = canonical;
        std::process::Command::new("open")
            .arg("-R")
            .arg(reveal_target)
            .spawn()?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = reveal_target;
        let parent = canonical.parent().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "missing parent directory")
        })?;
        open::that_detached(parent)
    }
}

pub fn reveal_stored_book_sync(app: &tauri::AppHandle, relative_path: &str) -> Result<(), String> {
    let (stem, ext) = validate_book_relative_path(relative_path)?;
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
    let books_dir = app_data.join("books");
    let candidate = books_dir.join(format!("{stem}.{ext}"));

    ensure_not_symlink(&candidate)?;
    let canonical = ensure_within_dir(&books_dir, &candidate)?;
    let meta = fs::symlink_metadata(&canonical)
        .map_err(|_| "No se encontró el archivo del libro.".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("La ruta del libro no corresponde a un archivo regular válido.".to_string());
    }
    reject_unsafe_os_path(&canonical)?;
    let reveal_target = strip_windows_verbatim_prefix(&canonical);

    reveal_path_in_file_manager(&canonical, &reveal_target)
        .map_err(|_| "No se pudo mostrar el archivo en el explorador.".to_string())
}

pub fn open_external_url_sync(_app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    let parsed = validate_external_http_url(url)?;
    open::that_detached(parsed.as_str())
        .map_err(|_| "No se pudo abrir el enlace en el navegador.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempTestDir(PathBuf);

    impl TempTestDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "librory_storage_test_{}_{}",
                label,
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&dir).expect("create temp test dir");
            Self(dir)
        }
    }

    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn initializes_storage_directories_and_writes_reads_removes_files() {
        let root = TempTestDir::new("rw");
        let app_data = root.0.join("data");
        let app_config = root.0.join("config");
        let (books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config).unwrap();
        assert!(books_dir.is_dir());
        assert!(covers_dir.is_dir());
        assert!(app_config.is_dir());

        let webp_payload = b"RIFF\x0c\x00\x00\x00WEBPVP8 \x00\x00\x00\x00";
        let rel_cover = write_cover_webp_in_dir(&covers_dir, "item-1", webp_payload).unwrap();
        assert_eq!(rel_cover, "covers/item-1.webp");
        assert_eq!(
            fs::read(covers_dir.join("item-1.webp")).unwrap(),
            webp_payload
        );
        assert!(write_cover_webp_in_dir(&covers_dir, "item-1", b"not-webp").is_err());
        assert!(write_cover_webp_in_dir(&covers_dir, "CON", webp_payload).is_err());
        assert!(write_cover_webp_in_dir(&covers_dir, "item-1", &[]).is_err());

        let pdf_bytes = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n";
        fs::write(books_dir.join("book-1.pdf"), pdf_bytes).unwrap();
        assert_eq!(
            read_book_file_from_dir(&books_dir, "books/book-1.pdf").unwrap(),
            pdf_bytes
        );
        assert!(validate_stored_book_for_open(&books_dir, "books/book-1.pdf").is_ok());

        fs::write(books_dir.join("evil-1.pdf"), b"MZ\x90\x00not-really-pdf").unwrap();
        assert!(validate_stored_book_for_open(&books_dir, "books/evil-1.pdf").is_err());
        assert!(read_book_file_from_dir(&books_dir, "books/../library.db").is_err());

        assert!(remove_stored_file_checked(&app_data, "books/book-1.pdf").unwrap());
        assert!(!books_dir.join("book-1.pdf").exists());
        assert!(remove_stored_file_checked(&app_data, "covers/item-1.webp").unwrap());
        assert!(!covers_dir.join("item-1.webp").exists());
        assert!(!remove_stored_file_checked(&app_data, "covers/nonexistent.webp").unwrap());
        assert!(remove_stored_file_checked(&app_data, "library.db").is_err());
    }

    #[test]
    fn gc_removes_only_unreferenced_expired_files() {
        let root = TempTestDir::new("gc");
        let app_data = root.0.join("data");
        let app_config = root.0.join("config");
        let (books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config).unwrap();

        fs::write(books_dir.join("keep.pdf"), b"%PDF-1.7\nkeep").unwrap();
        fs::write(books_dir.join("orphan.pdf"), b"%PDF-1.7\norphan-payload").unwrap();
        fs::write(
            covers_dir.join("orphan.webp"),
            b"RIFF\x0c\x00\x00\x00WEBPVP8 \x00\x00\x00\x00",
        )
        .unwrap();
        fs::write(books_dir.join(".import_temp.pdf"), b"tmp").unwrap();

        let referenced = HashSet::from(["books/keep.pdf".to_string()]);
        // Grace period 3600s preserves fresh files
        let fresh_report = gc_orphan_files_in_dir(&app_data, &referenced, 3600).unwrap();
        assert_eq!(fresh_report.scanned_files, 4);
        assert_eq!(fresh_report.removed_files, 0);

        // With 0s grace period (startup/manual GC test), all 3 unreferenced files are reaped
        let gc_report = gc_orphan_files_in_dir(&app_data, &referenced, 0).unwrap();
        assert_eq!(gc_report.removed_files, 3);
        assert!(gc_report.freed_bytes > 0);
        assert!(books_dir.join("keep.pdf").exists());
        assert!(!books_dir.join("orphan.pdf").exists());
        assert!(!covers_dir.join("orphan.webp").exists());
        assert!(!books_dir.join(".import_temp.pdf").exists());
    }

    #[test]
    fn computes_storage_usage_and_db_health_accurately() {
        use ts_rs::{Config, TS};

        let root = TempTestDir::new("usage");
        let app_data = root.0.join("data");
        let app_config = root.0.join("config");
        let (books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config).unwrap();
        let backups_dir = app_config.join("backups");
        fs::create_dir_all(&backups_dir).unwrap();

        let db = DbState::open_file(&app_config.join("library.db"), 2).unwrap();
        fs::write(books_dir.join("b1.pdf"), b"%PDF-1.7\n123456").unwrap();
        fs::write(
            covers_dir.join("b1.webp"),
            b"RIFF\x0c\x00\x00\x00WEBPVP8 \x00\x00\x00\x00",
        )
        .unwrap();
        fs::write(backups_dir.join("pre-restore-1.db"), b"backup-bytes").unwrap();

        let report = compute_storage_usage(&db, &app_data, &app_config).unwrap();
        assert_eq!(report.books_file_count, 1);
        assert_eq!(report.books_bytes, 15);
        assert_eq!(report.covers_file_count, 1);
        assert_eq!(report.covers_bytes, 20);
        assert_eq!(report.safety_backups_count, 1);
        assert_eq!(report.safety_backups_bytes, 12);
        assert!(report.db_bytes > 0);
        assert_eq!(
            report.total_bytes,
            report.db_bytes
                + report.books_bytes
                + report.covers_bytes
                + report.safety_backups_bytes
        );
        assert_eq!(report.schema_version, 16);
        assert_eq!(report.journal_mode.to_ascii_lowercase(), "wal");
        assert!(report.quick_check_ok);

        let cfg = Config::default().with_large_int("number");
        let decl = StorageUsageReport::decl(&cfg);
        assert!(decl.contains("quickCheckOk: boolean"));
        assert!(decl.contains("schemaVersion: number"));
        db.shutdown_maintenance();
    }

    #[test]
    fn reads_stored_and_user_cover_images_safely() {
        let root = TempTestDir::new("cover_read");
        let app_data = root.0.join("data");
        let app_config = root.0.join("config");
        let (_books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config).unwrap();

        let webp_payload = b"RIFF\x0c\x00\x00\x00WEBPVP8 \x00\x00\x00\x00";
        write_cover_webp_in_dir(&covers_dir, "cover-1", webp_payload).unwrap();
        assert_eq!(
            read_cover_file_from_dir(&covers_dir, "covers/cover-1.webp").unwrap(),
            webp_payload
        );
        assert!(read_cover_file_from_dir(&covers_dir, "covers/missing.webp")
            .unwrap()
            .is_empty());
        assert!(read_cover_file_from_dir(&covers_dir, "covers/../library.db").is_err());

        // Corrupted / non-WebP content stored as .webp must be rejected on read.
        fs::write(
            covers_dir.join("corrupt.webp"),
            b"RIFF\x24\x00\x00\x00WEBPVP8 \x00\x00",
        )
        .unwrap();
        assert!(read_cover_file_from_dir(&covers_dir, "covers/corrupt.webp").is_err());

        let png_path = root.0.join("custom.png");
        let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        fs::write(&png_path, png_bytes).unwrap();
        assert_eq!(
            read_validated_user_cover_image(&png_path).unwrap(),
            png_bytes
        );

        let svg_path = root.0.join("bad.svg");
        fs::write(&svg_path, b"<svg xmlns='http://www.w3.org/2000/svg'/>").unwrap();
        assert!(read_validated_user_cover_image(&svg_path).is_err());

        let empty_path = root.0.join("empty.jpg");
        fs::write(&empty_path, b"").unwrap();
        assert!(read_validated_user_cover_image(&empty_path).is_err());
    }

    #[test]
    fn concurrency_limiter_and_private_file_creation_enforce_bounds() {
        let limiter = ConcurrencyLimiter::new(2);
        let p1 = limiter.try_acquire();
        let p2 = limiter.try_acquire();
        assert!(p1.is_some());
        assert!(p2.is_some());
        assert!(limiter.try_acquire().is_none());
        drop(p1);
        assert!(limiter.try_acquire().is_some());

        // acquire_timeout blocks until a permit is released instead of rejecting immediately
        let wait_limiter = std::sync::Arc::new(ConcurrencyLimiter::new(1));
        let held = wait_limiter.try_acquire().unwrap();
        let cloned = std::sync::Arc::clone(&wait_limiter);
        let waiter = std::thread::spawn(move || {
            cloned.acquire_timeout(Duration::from_millis(500)).is_some()
        });
        std::thread::sleep(Duration::from_millis(30));
        drop(held);
        assert!(waiter.join().unwrap());

        let root = TempTestDir::new("private_file");
        let path = root.0.join("secret.part");
        let mut f = open_new_private_file(&path).unwrap();
        f.write_all(b"ok").unwrap();
        drop(f);
        assert!(open_new_private_file(&path).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let mut buf = Vec::new();
        open_readonly_no_follow(&path)
            .unwrap()
            .read_to_end(&mut buf)
            .unwrap();
        assert_eq!(buf, b"ok");
    }
}
