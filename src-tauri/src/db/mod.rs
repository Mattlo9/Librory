pub mod dto;
pub mod migrations;
pub mod repos;

use crate::error::AppError;
use crate::services::storage::{restrict_dir_permissions, restrict_file_permissions, retry_fs_op};
use crate::validation::ensure_not_symlink;
use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::Manager;

pub const DEFAULT_READ_POOL_SIZE: usize = 4;

struct ReaderPoolState {
    available: Vec<Connection>,
    total_open: usize,
    paused: bool,
}

struct ReaderPool {
    state: Mutex<ReaderPoolState>,
    condvar: Condvar,
}

impl ReaderPool {
    fn open_connections(db_path: &Path, size: usize) -> Result<Vec<Connection>, AppError> {
        let mut conns = Vec::with_capacity(size);
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        for _ in 0..size {
            let mut conn = Connection::open_with_flags(db_path, flags)
                .map_err(|err| AppError::from_sqlite("Error abriendo lector WAL", err))?;
            migrations::configure_readonly_connection(&mut conn)?;
            conns.push(conn);
        }
        Ok(conns)
    }

    fn open(db_path: &Path, size: usize) -> Result<Self, AppError> {
        let conns = Self::open_connections(db_path, size)?;
        Ok(Self {
            state: Mutex::new(ReaderPoolState {
                total_open: conns.len(),
                available: conns,
                paused: false,
            }),
            condvar: Condvar::new(),
        })
    }

    fn in_memory() -> Self {
        Self {
            state: Mutex::new(ReaderPoolState {
                available: Vec::new(),
                total_open: 0,
                paused: false,
            }),
            condvar: Condvar::new(),
        }
    }

    fn acquire(&self) -> Result<Option<Connection>, AppError> {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        while guard.paused || (guard.available.is_empty() && guard.total_open > 0) {
            guard = self
                .condvar
                .wait(guard)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        if guard.total_open == 0 {
            return Ok(None);
        }
        Ok(guard.available.pop())
    }

    fn release(&self, conn: Connection) {
        if !conn.is_autocommit() {
            let _ = conn.execute_batch("ROLLBACK;");
        }
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.total_open > 0 {
            guard.available.push(conn);
        } else {
            drop(guard);
            drop(conn);
            return;
        }
        self.condvar.notify_all();
    }

    fn pause_and_drain(&self, timeout: Duration) -> Result<(), AppError> {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.paused = true;
        let deadline = std::time::Instant::now() + timeout;
        while guard.available.len() < guard.total_open {
            let now = std::time::Instant::now();
            if now >= deadline {
                guard.paused = false;
                self.condvar.notify_all();
                return Err(AppError::database(
                    "La base de datos está ocupada temporalmente; inténtalo de nuevo.",
                ));
            }
            let remaining = deadline - now;
            let (next_guard, wait_res) = self
                .condvar
                .wait_timeout(guard, remaining)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard = next_guard;
            if wait_res.timed_out() && guard.available.len() < guard.total_open {
                guard.paused = false;
                self.condvar.notify_all();
                return Err(AppError::database(
                    "La base de datos está ocupada temporalmente; inténtalo de nuevo.",
                ));
            }
        }
        guard.available.clear();
        guard.total_open = 0;
        Ok(())
    }

    fn reopen_and_resume(&self, db_path: &Path, size: usize) -> Result<(), AppError> {
        let conns = if size > 0 {
            Self::open_connections(db_path, size)?
        } else {
            Vec::new()
        };
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.total_open = conns.len();
        guard.available = conns;
        guard.paused = false;
        self.condvar.notify_all();
        Ok(())
    }

    fn resume_empty(&self) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.available.clear();
        guard.total_open = 0;
        guard.paused = false;
        self.condvar.notify_all();
    }

    fn drain(&self) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.paused = true;
        guard.available.clear();
        guard.total_open = 0;
        self.condvar.notify_all();
    }
}

struct ReaderGuard<'a> {
    pool: &'a ReaderPool,
    conn: Option<Connection>,
}

impl<'a> ReaderGuard<'a> {
    fn new(pool: &'a ReaderPool, conn: Connection) -> Self {
        Self {
            pool,
            conn: Some(conn),
        }
    }
}

impl Drop for ReaderGuard<'_> {
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take() {
            self.pool.release(conn);
        }
    }
}

/// Real WAL SQLite pool: 1 mutex-guarded writer + up to 3 read-only WAL connections,
/// supporting coordinated handle draining and atomic file hot-swap for backup restore.
#[derive(Clone)]
pub struct DbPool {
    writer: Arc<Mutex<Option<Connection>>>,
    readers: Arc<ReaderPool>,
    db_path: Option<PathBuf>,
    read_pool_size: usize,
}

pub type DbState = DbPool;

impl DbPool {
    /// Creates a file-backed WAL `DbPool` (intended for app startup and multi-connection tests).
    pub fn open_file(db_path: &Path, read_pool_size: usize) -> Result<Self, AppError> {
        ensure_private_db_file(db_path)?;
        let mut writer_conn = Connection::open(db_path)
            .map_err(|err| AppError::from_sqlite("Error abriendo base de datos", err))?;
        restrict_file_permissions(db_path);
        migrations::configure_and_migrate_connection(&mut writer_conn)?;
        restrict_wal_sidecar_permissions(db_path);

        let readers = if read_pool_size > 0 {
            ReaderPool::open(db_path, read_pool_size)?
        } else {
            ReaderPool::in_memory()
        };

        Ok(Self {
            writer: Arc::new(Mutex::new(Some(writer_conn))),
            readers: Arc::new(readers),
            db_path: Some(db_path.to_path_buf()),
            read_pool_size,
        })
    }

    pub(crate) fn db_path(&self) -> Option<&Path> {
        self.db_path.as_deref()
    }

    /// Creates an in-memory `DbPool` where reads cleanly reuse the single writer connection.
    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, AppError> {
        let mut writer_conn = Connection::open_in_memory()
            .map_err(|err| AppError::from_sqlite("Error abriendo base de datos en memoria", err))?;
        migrations::configure_and_migrate_connection(&mut writer_conn)?;
        Ok(Self {
            writer: Arc::new(Mutex::new(Some(writer_conn))),
            readers: Arc::new(ReaderPool::in_memory()),
            db_path: None,
            read_pool_size: 0,
        })
    }

    fn lock_writer_recovered(&self) -> std::sync::MutexGuard<'_, Option<Connection>> {
        let mut guard = self
            .writer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(conn) = guard.as_mut() {
            if !conn.is_autocommit() {
                let _ = conn.execute_batch("ROLLBACK;");
            }
        }
        guard
    }

    /// Executes a single-statement read on a pooled read-only WAL connection when available,
    /// falling back to the writer connection for in-memory pools.
    pub fn with_read<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        if let Some(reader_conn) = self.readers.acquire()? {
            let guard = ReaderGuard::new(&self.readers, reader_conn);
            let conn_ref = guard
                .conn
                .as_ref()
                .ok_or_else(|| AppError::internal("Conexión de lectura no disponible."))?;
            return f(conn_ref);
        }
        let writer_guard = self.lock_writer_recovered();
        let writer = writer_guard
            .as_ref()
            .ok_or_else(|| AppError::database("La base de datos no está disponible."))?;
        f(writer)
    }

    /// Executes multi-SELECT reads inside a `BEGIN DEFERRED` snapshot transaction on a WAL reader.
    pub fn with_read_tx<T>(
        &self,
        f: impl FnOnce(&Transaction<'_>) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        if let Some(reader_conn) = self.readers.acquire()? {
            let mut guard = ReaderGuard::new(&self.readers, reader_conn);
            let conn = guard
                .conn
                .as_mut()
                .ok_or_else(|| AppError::internal("Conexión de lectura no disponible."))?;
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Deferred)
                .map_err(|err| AppError::from_sqlite("Error iniciando lectura consistente", err))?;
            return f(&tx);
        }
        let mut writer_guard = self.lock_writer_recovered();
        let writer = writer_guard
            .as_mut()
            .ok_or_else(|| AppError::database("La base de datos no está disponible."))?;
        let tx = writer
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|err| AppError::from_sqlite("Error iniciando lectura consistente", err))?;
        f(&tx)
    }

    /// Executes a write operation sequentially under the single writer mutex.
    pub fn with_write<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut writer_guard = self.lock_writer_recovered();
        let writer = writer_guard
            .as_mut()
            .ok_or_else(|| AppError::database("La base de datos no está disponible."))?;
        f(writer)
    }

    /// Executes a write operation inside a `BEGIN IMMEDIATE` transaction.
    pub fn with_write_tx<T>(
        &self,
        f: impl FnOnce(&Transaction<'_>) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut writer_guard = self.lock_writer_recovered();
        let writer = writer_guard
            .as_mut()
            .ok_or_else(|| AppError::database("La base de datos no está disponible."))?;
        let tx = writer
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| AppError::from_sqlite("Error iniciando transacción", err))?;
        let result = f(&tx)?;
        tx.commit()
            .map_err(|err| AppError::from_sqlite("Error confirmando transacción", err))?;
        Ok(result)
    }

    /// Drains all SQLite writer and WAL reader handles, atomically swaps `library.db` with
    /// `staged_db_path`, runs `on_swap_files` (for swapping `books/` and `covers/`), and reopens
    /// the pool. If any step fails after closing handles, rolls back files and DB cleanly.
    pub fn replace_database_with_hook<FSwap, FRollback>(
        &self,
        staged_db_path: &Path,
        on_swap_files: FSwap,
        on_rollback_files: FRollback,
    ) -> Result<(), AppError>
    where
        FSwap: FnOnce() -> Result<(), AppError>,
        FRollback: FnOnce(),
    {
        let Some(ref db_path) = self.db_path else {
            return Err(AppError::validation(
                "No se puede restaurar sobre una base de datos en memoria.",
            ));
        };
        ensure_not_symlink(db_path).map_err(AppError::validation)?;
        ensure_not_symlink(staged_db_path).map_err(AppError::validation)?;
        let parent = db_path
            .parent()
            .ok_or_else(|| AppError::io("No se pudo resolver la carpeta de la base de datos."))?;
        let rollback_db_path =
            parent.join(format!(".librory_restore_prev_{}.db", uuid::Uuid::new_v4()));

        // Lock ordering: always `writer` -> `readers` to prevent deadlocks.
        let mut writer_guard = self.lock_writer_recovered();
        self.readers.pause_and_drain(Duration::from_secs(5))?;

        // Flush WAL completely and verify no frames remain uncheckpointed before deleting sidecars.
        if let Some(conn) = writer_guard.as_ref() {
            let checkpoint_res = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            });
            match checkpoint_res {
                Ok((0, log, checkpointed)) if log < 0 || checkpointed >= log => {}
                _ => {
                    if self
                        .readers
                        .reopen_and_resume(db_path, self.read_pool_size)
                        .is_err()
                    {
                        self.readers.resume_empty();
                    }
                    return Err(AppError::database(
                        "No se pudo vaciar el registro WAL antes de restaurar; cierra otros procesos que usen la base de datos e inténtalo de nuevo.",
                    ));
                }
            }
        }
        let _ = writer_guard.take();

        let reopen_pool = |target_db: &Path, pool_readers: &ReaderPool, size: usize| {
            ensure_private_db_file(target_db)?;
            let mut new_conn = Connection::open(target_db)
                .map_err(|err| AppError::from_sqlite("Error reabriendo base de datos", err))?;
            restrict_file_permissions(target_db);
            migrations::configure_and_migrate_connection(&mut new_conn)?;
            restrict_wal_sidecar_permissions(target_db);
            pool_readers.reopen_and_resume(target_db, size)?;
            Ok::<Connection, AppError>(new_conn)
        };

        let restore_original_db = |writer_slot: &mut Option<Connection>| -> Result<(), AppError> {
            let mut rollback_errors: Vec<String> = Vec::new();
            if let Err(err) = remove_wal_sidecars(db_path) {
                rollback_errors.push(err.message);
            }
            if rollback_db_path.exists() {
                if db_path.exists() && retry_fs_op(|| fs::remove_file(db_path)).is_err() {
                    rollback_errors.push(
                        "No se pudo eliminar la base de datos fallida antes de revertir."
                            .to_string(),
                    );
                }
                if retry_fs_op(|| fs::rename(&rollback_db_path, db_path)).is_err() {
                    rollback_errors.push(format!(
                        "No se pudo restaurar la base de datos original desde '{}'.",
                        rollback_db_path.display()
                    ));
                }
            }
            match reopen_pool(db_path, &self.readers, self.read_pool_size) {
                Ok(orig_conn) => {
                    *writer_slot = Some(orig_conn);
                }
                Err(err) => {
                    self.readers.resume_empty();
                    rollback_errors.push(format!(
                        "No se pudo reabrir la base de datos original ({}).",
                        err.message
                    ));
                }
            }
            if rollback_errors.is_empty() {
                Ok(())
            } else {
                Err(AppError::io(format!(
                    "Error revirtiendo la restauración ({}). Copia de seguridad local conservada en '{}'.",
                    rollback_errors.join(" "),
                    rollback_db_path.display()
                )))
            }
        };

        if let Err(sidecar_err) = remove_wal_sidecars(db_path) {
            if let Err(rollback_err) = restore_original_db(&mut writer_guard) {
                return Err(AppError::io(format!(
                    "{} {}",
                    sidecar_err.message, rollback_err.message
                )));
            }
            return Err(sidecar_err);
        }

        if let Err(sym_err) = ensure_not_symlink(db_path).map_err(AppError::validation) {
            if let Err(rollback_err) = restore_original_db(&mut writer_guard) {
                return Err(AppError::io(format!(
                    "{} {}",
                    sym_err.message, rollback_err.message
                )));
            }
            return Err(sym_err);
        }

        if db_path.exists() && retry_fs_op(|| fs::rename(db_path, &rollback_db_path)).is_err() {
            let base_err = AppError::io(
                "No se pudo apartar la base de datos actual para restaurar el respaldo.",
            );
            if let Err(rollback_err) = restore_original_db(&mut writer_guard) {
                return Err(AppError::io(format!(
                    "{} {}",
                    base_err.message, rollback_err.message
                )));
            }
            return Err(base_err);
        }

        if retry_fs_op(|| fs::rename(staged_db_path, db_path)).is_err() {
            let base_err =
                AppError::io("No se pudo colocar la base de datos restaurada en su ubicación.");
            if let Err(rollback_err) = restore_original_db(&mut writer_guard) {
                return Err(AppError::io(format!(
                    "{} {}",
                    base_err.message, rollback_err.message
                )));
            }
            return Err(base_err);
        }
        restrict_file_permissions(db_path);

        if let Err(err) = on_swap_files() {
            if let Err(rollback_err) = restore_original_db(&mut writer_guard) {
                return Err(AppError::io(format!(
                    "{} {}",
                    err.message, rollback_err.message
                )));
            }
            return Err(err);
        }

        match reopen_pool(db_path, &self.readers, self.read_pool_size) {
            Ok(new_conn) => {
                *writer_guard = Some(new_conn);
                if rollback_db_path.exists() {
                    let _ = retry_fs_op(|| fs::remove_file(&rollback_db_path));
                }
                Ok(())
            }
            Err(err) => {
                self.readers.drain();
                on_rollback_files();
                if let Err(rollback_err) = restore_original_db(&mut writer_guard) {
                    return Err(AppError::io(format!(
                        "{} {}",
                        err.message, rollback_err.message
                    )));
                }
                Err(err)
            }
        }
    }

    pub async fn run_read<T, F>(&self, f: F) -> Result<T, AppError>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, AppError> + Send + 'static,
    {
        let pool = self.clone();
        tauri::async_runtime::spawn_blocking(move || pool.with_read(f))
            .await
            .map_err(|_| AppError::internal("Error interno ejecutando lectura de base de datos."))?
    }

    pub async fn run_read_tx<T, F>(&self, f: F) -> Result<T, AppError>
    where
        T: Send + 'static,
        F: FnOnce(&Transaction<'_>) -> Result<T, AppError> + Send + 'static,
    {
        let pool = self.clone();
        tauri::async_runtime::spawn_blocking(move || pool.with_read_tx(f))
            .await
            .map_err(|_| AppError::internal("Error interno ejecutando lectura de base de datos."))?
    }

    pub async fn run_write<T, F>(&self, f: F) -> Result<T, AppError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, AppError> + Send + 'static,
    {
        let pool = self.clone();
        tauri::async_runtime::spawn_blocking(move || pool.with_write(f))
            .await
            .map_err(|_| {
                AppError::internal("Error interno ejecutando escritura de base de datos.")
            })?
    }

    pub async fn run_write_tx<T, F>(&self, f: F) -> Result<T, AppError>
    where
        T: Send + 'static,
        F: FnOnce(&Transaction<'_>) -> Result<T, AppError> + Send + 'static,
    {
        let pool = self.clone();
        tauri::async_runtime::spawn_blocking(move || pool.with_write_tx(f))
            .await
            .map_err(|_| AppError::internal("Error interno ejecutando transacción."))?
    }

    /// Releases pooled WAL readers and executes incremental vacuum, `PRAGMA optimize`,
    /// and `PRAGMA wal_checkpoint(TRUNCATE)` cleanly on shutdown.
    pub fn shutdown_maintenance(&self) {
        // Lock ordering: always `writer` -> `readers`.
        let writer_guard = self.lock_writer_recovered();
        if self
            .readers
            .pause_and_drain(Duration::from_secs(2))
            .is_err()
        {
            self.readers.drain();
        }
        if let Some(writer) = writer_guard.as_ref() {
            let _ = writer.execute_batch(
                "PRAGMA incremental_vacuum(64);
                 PRAGMA optimize;
                 PRAGMA wal_checkpoint(TRUNCATE);",
            );
        }
    }
}

pub(crate) fn ensure_private_db_file(db_path: &Path) -> Result<(), AppError> {
    ensure_not_symlink(db_path).map_err(AppError::validation)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(db_path)
        {
            Ok(_file) => {}
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                restrict_file_permissions(db_path);
            }
            Err(_) => {
                return Err(AppError::io(
                    "No se pudo crear el archivo de base de datos con permisos privados.",
                ));
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = db_path;
    }
    Ok(())
}

pub(crate) fn remove_wal_sidecars(db_path: &Path) -> Result<(), AppError> {
    let base = db_path.to_string_lossy();
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{base}{suffix}"));
        match fs::symlink_metadata(&sidecar) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(AppError::validation(
                        "Se detectó un enlace simbólico en un archivo auxiliar de la base de datos.",
                    ));
                }
                retry_fs_op(|| fs::remove_file(&sidecar)).map_err(|_| {
                    AppError::io(
                        "No se pudo limpiar los archivos auxiliares WAL/SHM de la base de datos.",
                    )
                })?;
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err(AppError::io(
                    "No se pudo verificar los archivos auxiliares WAL/SHM de la base de datos.",
                ));
            }
        }
    }
    Ok(())
}

fn restrict_wal_sidecar_permissions(db_path: &Path) {
    let base = db_path.to_string_lossy();
    let wal_path = Path::new(&format!("{base}-wal")).to_path_buf();
    let shm_path = Path::new(&format!("{base}-shm")).to_path_buf();
    if wal_path.exists() {
        restrict_file_permissions(&wal_path);
    }
    if shm_path.exists() {
        restrict_file_permissions(&shm_path);
    }
}

pub fn init_db(app: &tauri::AppHandle) -> Result<DbState, Box<dyn std::error::Error>> {
    let config_dir = app.path().app_config_dir()?;
    std::fs::create_dir_all(&config_dir)?;
    restrict_dir_permissions(&config_dir);
    let db_path = config_dir.join("library.db");
    let pool = DbPool::open_file(&db_path, DEFAULT_READ_POOL_SIZE)
        .map_err(|err| std::io::Error::other(err.message))?;
    Ok(pool)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempDbDir(PathBuf);

    impl TempDbDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "librory_dbpool_test_{}_{}",
                label,
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
    }

    impl Drop for TempDbDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn runs_all_nine_migrations_and_verifies_pragmas_and_indexes() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_read(|conn| {
            let fk: i64 = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
            let rt: i64 = conn
                .query_row("PRAGMA recursive_triggers", [], |r| r.get(0))
                .unwrap();
            let temp_store: i64 = conn.query_row("PRAGMA temp_store", [], |r| r.get(0)).unwrap();
            let auto_vac: i64 = conn.query_row("PRAGMA auto_vacuum", [], |r| r.get(0)).unwrap();
            let cache_size: i64 = conn.query_row("PRAGMA cache_size", [], |r| r.get(0)).unwrap();
            let wal_autocheckpoint: i64 = conn
                .query_row("PRAGMA wal_autocheckpoint", [], |r| r.get(0))
                .unwrap();
            let journal_size_limit: i64 = conn
                .query_row("PRAGMA journal_size_limit", [], |r| r.get(0))
                .unwrap();
            assert_eq!(fk, 1);
            assert_eq!(rt, 1);
            assert_eq!(temp_store, 2);
            assert_eq!(auto_vac, 2); // INCREMENTAL
            assert_eq!(cache_size, -16384);
            assert_eq!(wal_autocheckpoint, 4000);
            assert_eq!(journal_size_limit, 67_108_864);

            let applied: Vec<i64> = conn
                .prepare("SELECT version FROM _sqlx_migrations WHERE success = 1 ORDER BY version")
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            assert_eq!(
                applied,
                vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]
            );

            // Redundant indexes dropped in 009 & 016 must be gone
            let dropped_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN (
                        'idx_book_content_sections_item',
                        'idx_study_sessions_phase_date',
                        'idx_study_sessions_focus_date',
                        'idx_item_shelves_shelf',
                        'idx_item_tags_tag'
                    )",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(dropped_count, 0);

            // Migration 016 table & indexes must exist
            let has_note_links: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'note_links')",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
                != 0;
            assert!(has_note_links);
            for idx_name in [
                "idx_note_links_target",
                "idx_study_sessions_focus_covering",
                "idx_item_shelves_shelf_item",
                "idx_item_tags_tag_item",
                "idx_bookmarks_updated_at",
                "idx_items_author_title",
            ] {
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?1)",
                        [idx_name],
                        |r| r.get::<_, i64>(0),
                    )
                    .unwrap()
                    != 0;
                assert!(exists, "index {idx_name} must exist");
            }

            // finished_at column and partial indexes added in 009 must exist
            let has_finished_at: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM pragma_table_info('items') WHERE name = 'finished_at')",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
                != 0;
            assert!(has_finished_at);

            let has_cover_preset: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM pragma_table_info('items') WHERE name = 'cover_preset')",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
                != 0;
            assert!(has_cover_preset);

            for col in ["rating", "publication_year", "started_at"] {
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('items') WHERE name = ?1)",
                        [col],
                        |r| r.get::<_, i64>(0),
                    )
                    .unwrap()
                    != 0;
                assert!(exists, "column items.{col} must exist");
            }

            let has_bookmarks_table: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bookmarks')",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
                != 0;
            assert!(has_bookmarks_table);

            let res = conn.execute("ATTACH DATABASE ':memory:' AS evil", []);
            assert!(res.is_err(), "ATTACH DATABASE must stay denied");
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn wal_pool_supports_concurrent_reads_and_shutdown_maintenance() {
        let dir = TempDbDir::new("wal");
        let db_path = dir.0.join("library.db");
        let pool = DbPool::open_file(&db_path, 3).unwrap();

        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, status, file_path, file_format, finished_at)
                 VALUES ('i1', 'Libro WAL', 'Autor', 'finished', 'books/i1.pdf', 'pdf', '2026-12-10T10:00:00Z')",
                [],
            )
            .map_err(|e| AppError::from_sqlite("insert", e))?;
            Ok(())
        })
        .unwrap();

        std::thread::scope(|scope| {
            let mut handles = Vec::new();
            for _ in 0..6 {
                let p = pool.clone();
                handles.push(scope.spawn(move || {
                    p.with_read_tx(|tx| {
                        let count: i64 = tx
                            .query_row("SELECT COUNT(*) FROM items", [], |r| r.get(0))
                            .unwrap();
                        assert_eq!(count, 1);
                        Ok(())
                    })
                    .unwrap();
                }));
            }
            for h in handles {
                h.join().unwrap();
            }
        });

        // Read-only connection must refuse writes
        let write_err = pool.with_read(|conn| {
            conn.execute("DELETE FROM items WHERE id = 'i1'", [])
                .map_err(|e| AppError::from_sqlite("write on ro", e))
        });
        assert!(write_err.is_err());

        pool.shutdown_maintenance();
    }

    #[test]
    fn upgrades_legacy_sqlx_sha384_and_windows_crlf_sha256_databases() {
        use sha2::{Digest, Sha256, Sha384};

        let dir = TempDbDir::new("legacy_upgrade");
        let db_path = dir.0.join("library.db");

        // Build a v0.4.2-like database: migrations 1..8 applied, where:
        // - v1, v3, v4 have sqlx SHA-384 (LF)
        // - v2 has sqlx SHA-384 (CRLF)
        // - v5..v8 have Windows rusqlite SHA-256 (CRLF)
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "PRAGMA foreign_keys = ON;
                 PRAGMA recursive_triggers = ON;
                 CREATE TABLE _sqlx_migrations (
                     version BIGINT PRIMARY KEY,
                     description TEXT NOT NULL,
                     installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                     success BOOLEAN NOT NULL,
                     checksum BLOB NOT NULL,
                     execution_time BIGINT NOT NULL
                 );",
            )
            .unwrap();

            for spec in migrations::migration_specs()
                .into_iter()
                .filter(|s| s.version <= 8)
            {
                conn.execute_batch(spec.sql).unwrap();
                let lf = spec.sql.replace("\r\n", "\n");
                let crlf = lf.replace('\n', "\r\n");
                let checksum = match spec.version {
                    1 | 3 | 4 => Sha384::digest(lf.as_bytes()).to_vec(),
                    2 => Sha384::digest(crlf.as_bytes()).to_vec(),
                    _ => Sha256::digest(crlf.as_bytes()).to_vec(),
                };
                conn.execute(
                    "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
                     VALUES (?1, ?2, 1, ?3, 0)",
                    rusqlite::params![spec.version, spec.description, checksum],
                )
                .unwrap();
            }

            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('legacy-1', 'Libro Legacy', 'Autor', 'books/legacy-1.pdf', 'pdf')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content)
                 VALUES ('legacy-1', 1, 'Cap 1', 'Contenido legacy sobre epistemología distribuida.')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO notes (id, title, content, folder, tags_json, is_pinned)
                 VALUES ('n-target', 'Epistemología', 'Base', '', '[]', 0),
                        ('n-source', 'Puente', 'Ver [[epistemología|epist]] ahora.', '', '[]', 0)",
                [],
            )
            .unwrap();
        }

        // Opening with DbPool must accept legacy checksums, apply 9..=16, compress legacy rows,
        // and backfill note_links.
        let pool = DbPool::open_file(&db_path, 2).expect("legacy db must upgrade cleanly");
        pool.with_read_tx(|tx| {
            let applied: Vec<i64> = tx
                .prepare("SELECT version FROM _sqlx_migrations WHERE success = 1 ORDER BY version")
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            assert_eq!(
                applied,
                vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]
            );

            let backlinks = repos::notes::list_note_backlinks(tx, "n-target", "Epistemología")?;
            assert_eq!(backlinks.len(), 1);
            assert_eq!(backlinks[0].id, "n-source");

            let (raw_len, zstd_len): (i64, i64) = tx
                .query_row(
                    "SELECT length(content), length(content_zstd)
                     FROM book_content_sections WHERE item_id = 'legacy-1'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!(raw_len, 0);
            assert!(zstd_len > 0);

            let res = repos::book_content::search_book_content_fts(
                tx,
                "epistemologia",
                None,
                None,
                None,
                Some(10),
                Some(0),
            )?;
            assert_eq!(res.total_hits, 1);
            assert!(res.hits[0].snippet.contains('\u{E000}'));
            Ok(())
        })
        .unwrap();
        pool.shutdown_maintenance();
        drop(pool);

        // A genuinely tampered checksum must still be rejected.
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "UPDATE _sqlx_migrations SET checksum = X'DEADBEEF' WHERE version = 1",
                [],
            )
            .unwrap();
        }
        assert!(DbPool::open_file(&db_path, 1).is_err());
    }

    #[test]
    fn cold_start_skips_legacy_book_content_compression_scan_after_v10() {
        let dir = TempDbDir::new("cold_start_no_scan");
        let db_path = dir.0.join("library.db");

        {
            let pool = DbPool::open_file(&db_path, 2).unwrap();
            pool.shutdown_maintenance();
        }

        // Insert a synthetic uncompressed row on a DB that already has migration 10 recorded.
        // Note: trigger on book_content_sections allows raw content when content_zstd IS NULL.
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('probe-1', 'Probe', 'Autor', 'books/probe-1.pdf', 'pdf')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content, content_zstd)
                 VALUES ('probe-1', 1, 'Ch 1', 'uncompressed sentinel text', NULL)",
                [],
            )
            .unwrap();
        }

        // Routine reopen must NOT scan or rewrite book_content_sections once v10 is already applied.
        let pool = DbPool::open_file(&db_path, DEFAULT_READ_POOL_SIZE).unwrap();
        pool.with_read(|conn| {
            let (raw, has_zstd): (String, bool) = conn
                .query_row(
                    "SELECT content, content_zstd IS NOT NULL
                     FROM book_content_sections WHERE item_id = 'probe-1'",
                    [],
                    |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)),
                )
                .unwrap();
            assert_eq!(raw, "uncompressed sentinel text");
            assert!(!has_zstd);
            Ok(())
        })
        .unwrap();
        pool.shutdown_maintenance();
    }

    #[test]
    fn schema_triggers_external_content_fts_and_009_bounds_enforce_integrity() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            assert!(conn
                .execute(
                    "INSERT INTO items (id, title, file_path, file_format) VALUES ('id1', 'Bad', 'books/../library.db', 'pdf')",
                    [],
                )
                .is_err());
            assert!(conn
                .execute(
                    "INSERT INTO items (id, title, file_path, cover_path, file_format) VALUES ('id2', 'Bad', 'books/id2.pdf', 'covers/../evil.webp', 'pdf')",
                    [],
                )
                .is_err());
            assert!(conn
                .execute(
                    "INSERT INTO tags (id, name, color) VALUES ('t1', 'bad', 'red;url(evil)')",
                    [],
                )
                .is_err());
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('i1', 'Filosofía Política', 'Autor', 'books/i1.pdf', 'pdf')",
                [],
            )
            .unwrap();
            assert!(conn
                .execute("UPDATE items SET current_page = -5 WHERE id = 'i1'", [])
                .is_err());

            // 009 trigger bounds: interval > 3650 or ease > 3.5 must fail
            assert!(conn
                .execute(
                    "INSERT INTO flashcards (id, item_id, front_markdown, due_date, interval_days)
                     VALUES ('fc_bad1', 'i1', 'Q', '2026-12-14', 4000)",
                    [],
                )
                .is_err());
            assert!(conn
                .execute(
                    "INSERT INTO flashcards (id, item_id, front_markdown, due_date, ease_factor)
                     VALUES ('fc_bad2', 'i1', 'Q', '2026-12-14', 4.2)",
                    [],
                )
                .is_err());

            conn.execute(
                "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color)
                 VALUES ('h1', 'i1', 'Cita epistemológica', 'Nota propia', 3, 'amber')",
                [],
            )
            .unwrap();
            // 010 validation trigger: both content and content_zstd empty must fail
            assert!(conn
                .execute(
                    "INSERT INTO book_content_sections (item_id, page_number, section_title, content, content_zstd)
                     VALUES ('i1', 1, 'Empty', '', NULL)",
                    [],
                )
                .is_err());

            let compressed =
                repos::book_content::compress_section_text("Epistemología aplicada").unwrap();
            conn.execute(
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content, content_zstd)
                 VALUES ('i1', 1, 'Cap 1', '', ?1)",
                rusqlite::params![compressed],
            )
            .unwrap();
            let sec_rowid = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO book_content_fts (rowid, section_title, content)
                 VALUES (?1, 'Cap 1', 'Epistemología aplicada')",
                rusqlite::params![sec_rowid],
            )
            .unwrap();

            // Cascade delete + FTS integrity check
            conn.execute("DELETE FROM items WHERE id = 'i1'", []).unwrap();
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
                "INSERT INTO book_content_fts(book_content_fts) VALUES('integrity-check')",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn fts5_filters_push_down_before_limit_across_domains() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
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
                    rusqlite::params![book_id, format!("Extra {idx:03}"), format!("books/{book_id}.pdf")],
                )
                .unwrap();
            }
            conn.execute(
                "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color, created_at, updated_at)
                 VALUES ('hl-target', 'book-target', 'epistemologia objetivo precisa', '', 12, 'sage', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO notes (id, title, content, folder, tags_json, item_id, is_pinned, created_at, updated_at)
                 VALUES ('note-folder', 'Nota Carpeta', 'epistemologia en carpeta', 'Proyectos', '[]', 'book-target', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
                        ('note-root-none', 'Nota Raiz Libre', 'epistemologia libre raiz', '', '[]', NULL, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO flashcards (id, highlight_id, item_id, card_type, front_markdown, back_markdown, source_quote, page_number, state, due_date, interval_days, ease_factor, repetitions, lapses, is_suspended, created_at, updated_at)
                 VALUES ('fc-mature-due', NULL, 'book-target', 'cloze', 'La {{c1::epistemologia}} estudia el saber', '', 'epistemologia', 5, 'review', '2026-12-10', 30, 2.5, 4, 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
                        ('fc-suspended', NULL, 'book-target', 'recall', 'Cita epistemologia suspendida', '', 'epistemologia', 7, 'new', '2026-12-20', 0, 2.5, 0, 0, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();

            for idx in 0..60 {
                let ts = format!("2026-12-13T10:{:02}:00Z", idx % 60);
                conn.execute(
                    "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color, created_at, updated_at)
                     VALUES (?1, 'book-extra-000', 'epistemologia distractor comun', '', 1, 'amber', ?2, ?2)",
                    rusqlite::params![format!("hl-noise-{idx:02}"), ts],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO notes (id, title, content, folder, tags_json, item_id, is_pinned, created_at, updated_at)
                     VALUES (?1, ?2, 'epistemologia distractor comun', 'Archivo', '[]', 'book-extra-000', 0, ?3, ?3)",
                    rusqlite::params![format!("note-noise-{idx:02}"), format!("Noise {idx}"), ts],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO flashcards (id, highlight_id, item_id, card_type, front_markdown, back_markdown, source_quote, page_number, state, due_date, interval_days, ease_factor, repetitions, lapses, is_suspended, created_at, updated_at)
                     VALUES (?1, NULL, 'book-extra-000', 'qa', 'Pregunta epistemologia distractor', 'Respuesta', '', 1, 'learning', '2026-12-30', 1, 2.5, 1, 0, 0, ?2, ?2)",
                    rusqlite::params![format!("fc-noise-{idx:02}"), ts],
                )
                .unwrap();
            }
            Ok(())
        })
        .unwrap();

        pool.with_read(|conn| {
            let book_options = repos::study::list_pomodoro_book_options(conn)?;
            assert_eq!(book_options.len(), 110);
            assert_eq!(book_options[0].id, "book-target");

            let hl_hits = repos::highlights::search_highlights_fts(
                conn,
                "epistemologia",
                Some("sage"),
                Some("book-target"),
                Some(50),
            )?;
            assert_eq!(hl_hits.len(), 1);
            assert_eq!(hl_hits[0].highlight.id, "hl-target");

            // Also verify case-insensitive folder filter on notes
            let note_folder_hits = repos::notes::search_notes_fts(
                conn,
                "epistemologia",
                Some("proyectos"),
                Some("book-target"),
                false,
                Some(50),
            )?;
            assert_eq!(note_folder_hits.len(), 1);
            assert_eq!(note_folder_hits[0].id, "note-folder");

            let fc_mature = repos::flashcards::search_flashcards_fts(
                conn,
                "epistemologia",
                repos::flashcards::FlashcardFtsFilters {
                    item_id: Some("book-target"),
                    card_type: Some("cloze"),
                    status: Some("mature"),
                    local_date: None,
                },
                Some(50),
            )?;
            assert_eq!(fc_mature.len(), 1);
            assert_eq!(fc_mature[0].card.id, "fc-mature-due");
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn migration_13_validates_legacy_and_v2_cover_presets_in_sqlite_triggers() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            // Accepts legacy style:palette
            conn.execute(
                "INSERT INTO items (id, title, author, status, file_path, file_format, cover_preset)
                 VALUES ('cov-legacy', 'Libro Legacy', 'Autor', 'to_read', 'books/cov-legacy.pdf', 'pdf', 'orbit:sand')",
                [],
            )
            .unwrap();

            // Accepts extended v2 JSON cover preset
            let v2_preset = r##"{"v":2,"style":"collage","palette":"sand","size":"xl","bg":"#f4efe3","accent":"#d97706","showAuthor":false}"##;
            conn.execute(
                "INSERT INTO items (id, title, author, status, file_path, file_format, cover_preset)
                 VALUES ('cov-v2', 'Libro V2', 'Autor', 'to_read', 'books/cov-v2.pdf', 'pdf', ?1)",
                rusqlite::params![v2_preset],
            )
            .unwrap();

            // Update to another valid v2 preset succeeds
            conn.execute(
                "UPDATE items SET cover_preset = ?1 WHERE id = 'cov-legacy'",
                rusqlite::params![r#"{"v":2,"style":"bauhaus","palette":"ivory","size":"lg"}"#],
            )
            .unwrap();

            // Rejects invalid strings on insert and update
            let bad_insert = conn.execute(
                "INSERT INTO items (id, title, author, status, file_path, file_format, cover_preset)
                 VALUES ('cov-bad', 'Bad', 'Autor', 'to_read', 'books/cov-bad.pdf', 'pdf', 'invalid-no-colon')",
                [],
            );
            assert!(bad_insert.is_err());

            let bad_v1_json = conn.execute(
                "UPDATE items SET cover_preset = ?1 WHERE id = 'cov-v2'",
                rusqlite::params![r#"{"v":1,"style":"orbit","palette":"sand"}"#],
            );
            assert!(bad_v1_json.is_err());

            let oversized_v2 = format!(
                r#"{{"v":2,"style":"orbit","palette":"sand","pad":"{}"}}"#,
                "a".repeat(500)
            );
            let bad_oversize = conn.execute(
                "UPDATE items SET cover_preset = ?1 WHERE id = 'cov-v2'",
                rusqlite::params![oversized_v2],
            );
            assert!(bad_oversize.is_err());

            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn migration_14_validates_source_url_triggers_and_index() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            let has_source_url: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM pragma_table_info('items') WHERE name = 'source_url')",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
                != 0;
            assert!(has_source_url);

            let has_idx: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_items_source_url')",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
                != 0;
            assert!(has_idx);

            conn.execute(
                "INSERT INTO items (id, title, type, status, file_path, file_format, source_url)
                 VALUES ('src-ok', 'Artículo', 'article', 'inbox', 'books/src-ok.epub', 'epub', 'https://example.org/read')",
                [],
            )
            .unwrap();

            assert!(conn
                .execute(
                    "INSERT INTO items (id, title, type, status, file_path, file_format, source_url)
                     VALUES ('src-bad-js', 'Mal', 'article', 'inbox', 'books/src-bad-js.epub', 'epub', 'javascript:alert(1)')",
                    [],
                )
                .is_err());

            assert!(conn
                .execute(
                    "UPDATE items SET source_url = 'file:///etc/passwd' WHERE id = 'src-ok'",
                    [],
                )
                .is_err());

            let too_long = format!("https://example.org/{}", "a".repeat(2040));
            assert!(conn
                .execute(
                    "UPDATE items SET source_url = ?1 WHERE id = 'src-ok'",
                    rusqlite::params![too_long],
                )
                .is_err());

            Ok(())
        })
        .unwrap();
    }
}
