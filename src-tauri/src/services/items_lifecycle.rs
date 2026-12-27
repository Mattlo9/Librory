use crate::db::dto::{GcReport, ItemFilePathsRow};
use crate::db::{repos, DbPool};
use crate::error::AppError;
use crate::services::{book_protocol, epub, storage};
use crate::validation::validate_book_relative_path;
use std::path::Path;

/// Atomically deletes items from SQLite inside a transaction, then cleans up
/// their associated `books/*` and `covers/*` files from disk with Windows lock retries.
/// Locked files that fail disk removal remain tracked as tolerably failed so the DB commit
/// holds and the startup orphan GC reaps them later.
pub fn delete_items_with_files(
    db: &DbPool,
    app_data: &Path,
    ids: Vec<String>,
) -> Result<Vec<ItemFilePathsRow>, AppError> {
    let deleted = db.with_write_tx(|tx| repos::items::bulk_delete_items(tx, ids))?;
    let books_dir = app_data.join("books");
    for row in &deleted {
        if row.file_path.starts_with("books/") {
            if let Ok((stem, ext)) = validate_book_relative_path(&row.file_path) {
                let book_path = books_dir.join(format!("{stem}.{ext}"));
                epub::evict_cached_book(&book_path);
                book_protocol::evict_cached_book(&book_path);
            }
            let _ = storage::remove_stored_file_checked(app_data, &row.file_path);
        }
        if let Some(ref cover_path) = row.cover_path {
            if cover_path.starts_with("covers/") {
                let _ = storage::remove_stored_file_checked(app_data, cover_path);
            }
        }
    }
    Ok(deleted)
}

/// Runs orphan file garbage collection comparing DB references against `books/` and `covers/`.
pub fn run_orphan_gc(
    db: &DbPool,
    app_data: &Path,
    min_age_secs: u64,
) -> Result<GcReport, AppError> {
    let referenced = db.with_read(repos::items::list_referenced_storage_paths)?;
    storage::gc_orphan_files_in_dir(app_data, &referenced, min_age_secs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::dto::CreateItemInput;
    use std::fs;
    use std::path::PathBuf;

    struct TempLifecycleDir(PathBuf);

    impl TempLifecycleDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "librory_lifecycle_test_{}_{}",
                label,
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempLifecycleDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn coordinated_delete_removes_db_rows_and_disk_files_and_gc_cleans_leaks() {
        let dir = TempLifecycleDir::new("coord");
        let app_data = dir.0.join("data");
        let app_config = dir.0.join("config");
        let (books_dir, covers_dir) =
            storage::ensure_local_storage_dirs(&app_data, &app_config).unwrap();
        let db = DbPool::open_file(&app_config.join("library.db"), 2).unwrap();

        fs::write(books_dir.join("real-1.pdf"), b"%PDF-1.7\nbody").unwrap();
        storage::write_cover_webp_in_dir(
            &covers_dir,
            "real-1",
            b"RIFF\x24\x00\x00\x00WEBPVP8 \x00\x00",
        )
        .unwrap();
        fs::write(books_dir.join("leaked.epub"), b"PK\x03\x04orphan").unwrap();

        db.with_write(|conn| {
            let item = repos::items::prepare_create_item(CreateItemInput {
                id: Some("real-1".to_string()),
                title: "Libro Real".to_string(),
                author: None,
                item_type: None,
                status: None,
                file_path: "books/real-1.pdf".to_string(),
                cover_path: Some("covers/real-1.webp".to_string()),
                cover_preset: None,
                file_format: "pdf".to_string(),
                file_hash: None,
                file_size: Some(12),
                page_count: Some(1),
                current_page: Some(0),
                is_favorite: Some(0),
                notes: None,
                source_url: None,
                rating: None,
                publication_year: None,
                started_at: None,
                finished_at: None,
            })?;
            repos::items::create_item(conn, item)?;
            Ok(())
        })
        .unwrap();

        let deleted = delete_items_with_files(&db, &app_data, vec!["real-1".to_string()]).unwrap();
        assert_eq!(deleted.len(), 1);
        assert!(!books_dir.join("real-1.pdf").exists());
        assert!(!covers_dir.join("real-1.webp").exists());

        let gc = run_orphan_gc(&db, &app_data, 0).unwrap();
        assert_eq!(gc.removed_files, 1);
        assert!(!books_dir.join("leaked.epub").exists());
    }
}
