use crate::db::DbState;
use crate::error::AppError;
use crate::services::storage::{restrict_file_permissions, retry_fs_op};
use crate::time;
use crate::validation::{
    ensure_not_symlink, is_windows_reserved_name, reject_unsafe_os_path,
    strip_windows_verbatim_prefix,
};
use rusqlite::{backup::Backup, Connection};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BackupReport {
    pub path: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub size_bytes: u64,
    pub created_at: String,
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

/// Performs an online, WAL-consistent SQLite backup to `target_path` via a temporary sibling,
/// runs `PRAGMA quick_check` on the snapshot, and swaps it atomically onto `target_path`.
pub fn backup_database_to_path(
    pool: &DbState,
    target_path: &Path,
) -> Result<BackupReport, AppError> {
    reject_unsafe_os_path(target_path).map_err(AppError::validation)?;
    let resolved = resolve_backup_extension(target_path);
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

    let tmp_path = parent.join(format!(".librory_backup_{}.tmp", uuid::Uuid::new_v4()));
    let backup_result = (|| -> Result<(), AppError> {
        let mut dst_conn = Connection::open(&tmp_path)
            .map_err(|err| AppError::from_sqlite("Error creando archivo de respaldo", err))?;

        pool.with_read(|src_conn| {
            let backup = Backup::new(src_conn, &mut dst_conn)
                .map_err(|err| AppError::from_sqlite("Error inicializando respaldo SQLite", err))?;
            backup
                .run_to_completion(256, Duration::from_millis(5), None)
                .map_err(|err| AppError::from_sqlite("Error copiando páginas de respaldo", err))?;
            Ok(())
        })?;

        let check_status: String = dst_conn
            .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))
            .map_err(|err| {
                AppError::from_sqlite("Error verificando integridad del respaldo", err)
            })?;
        if !check_status.eq_ignore_ascii_case("ok") {
            return Err(AppError::database(
                "El archivo de respaldo no superó la verificación de integridad.",
            ));
        }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn backs_up_wal_database_atomically_and_verifies_integrity() {
        let dir =
            std::env::temp_dir().join(format!("librory_backup_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let src_db = dir.join("source.db");
        let dst_db = dir.join("snapshot-backup");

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
        drop(pool);

        let _ = fs::remove_dir_all(&dir);
    }
}
