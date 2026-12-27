use crate::db::dto::GcReport;
use crate::db::DbState;
use crate::error::AppError;
use crate::services::backup::{
    backup_database_service, backup_full_library_service, pick_and_inspect_backup_service,
    restore_backup_service, BackupInspectReport, BackupReport, FullBackupReport,
    PendingRestoreState, RestoreReport,
};
use crate::services::book_protocol;
use crate::services::epub::{
    self, extract_epub_metadata, open_epub_book, read_epub_chapter, read_epub_cover_image,
    EpubBookManifest, EpubChapterPayload, EpubMetadataReport,
};
use crate::services::export::{
    export_anki_tsv_from_db_service, export_markdown_file_service,
    export_obsidian_vault_from_db_service, AnkiExportReport, VaultExportReport,
};
use crate::services::import::{
    import_book_file_service, pick_cover_image_bytes_service, pick_importable_files_service,
    ApprovedImportPaths, ImportedFileReport,
};
use crate::services::items_lifecycle;
use crate::services::storage::{
    self, compute_storage_usage, get_storage_diagnostics, open_data_directory_sync,
    open_external_url_sync, open_stored_book_sync, read_book_file_from_dir,
    read_cover_file_from_dir, read_validated_user_cover_image, reveal_stored_book_sync,
    write_cover_webp_in_dir, StorageDiagnostics, StorageUsageReport,
};
use crate::services::web_article::{
    fetch_web_article_html_service, fetch_web_image_preview_service, save_web_article_epub_service,
    FetchedWebPage, SaveWebArticleEpubInput, SavedWebArticleEpubReport,
};
use tauri::Manager;

#[tauri::command]
pub async fn ensure_storage_directories(
    app: tauri::AppHandle,
) -> Result<StorageDiagnostics, String> {
    tauri::async_runtime::spawn_blocking(move || get_storage_diagnostics(&app))
        .await
        .map_err(|_| "Error interno al verificar almacenamiento local.".to_string())?
}

#[tauri::command]
pub async fn read_book_file(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
        let books_dir = app_data.join("books");
        let bytes = read_book_file_from_dir(&books_dir, &relative_path)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|_| "Error interno al leer el libro local.".to_string())?
}

#[tauri::command]
pub async fn read_cover_file(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
        let covers_dir = app_data.join("covers");
        let bytes = read_cover_file_from_dir(&covers_dir, &relative_path)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|_| "Error interno al leer la portada local.".to_string())?
}

#[tauri::command]
pub async fn pick_cover_image(app: tauri::AppHandle) -> Result<tauri::ipc::Response, String> {
    let bytes = pick_cover_image_bytes_service(app).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn read_dropped_cover_image(
    approved: tauri::State<'_, ApprovedImportPaths>,
    source_path: String,
) -> Result<tauri::ipc::Response, String> {
    let approved_clone = approved.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let raw_path = std::path::PathBuf::from(&source_path);
        let canonical = approved_clone.consume_dropped_cover(&raw_path)?;
        let bytes = read_validated_user_cover_image(&canonical)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|_| "Error interno al leer la imagen arrastrada.".to_string())?
}

#[tauri::command]
pub async fn write_cover_webp(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let item_id = request
        .headers()
        .get("x-item-id")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .ok_or_else(|| "Falta el identificador de portada (x-item-id).".to_string())?
        .to_string();

    // Note: tauri::ipc::Request<'_> only exposes `&InvokeBody` (borrowed) in tauri 2.12,
    // and this crate does not enable `tokio/rt-multi-thread` for `block_in_place`, so we
    // clone into `'static` `spawn_blocking` rather than stalling async runtime workers on disk I/O.
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => {
            storage::validate_cover_payload(&item_id, raw)?;
            raw.clone()
        }
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("La portada debe enviarse como bytes WebP sin codificar.".to_string());
        }
    };

    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
        let covers_dir = app_data.join("covers");
        write_cover_webp_in_dir(&covers_dir, &item_id, &bytes)
    })
    .await
    .map_err(|_| "Error interno al guardar la portada.".to_string())?
}

#[tauri::command]
pub async fn remove_stored_file(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| AppError::io("No se pudo resolver el directorio local."))?;
        if let Ok((stem, ext)) = crate::validation::validate_book_relative_path(&relative_path) {
            let book_path = app_data.join("books").join(format!("{stem}.{ext}"));
            epub::evict_cached_book(&book_path);
            book_protocol::evict_cached_book(&book_path);
        }
        let _ = storage::remove_stored_file_checked(&app_data, &relative_path)?;
        Ok(())
    })
    .await
    .map_err(|_| AppError::internal("Error interno al eliminar el archivo local."))?
}

#[tauri::command]
pub async fn gc_orphan_files(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<GcReport, AppError> {
    let pool = state.inner().clone();
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::io("No se pudo resolver el directorio local."))?;
    tauri::async_runtime::spawn_blocking(move || {
        items_lifecycle::run_orphan_gc(&pool, &app_data, 300)
    })
    .await
    .map_err(|_| AppError::internal("Error interno ejecutando limpieza de archivos huérfanos."))?
}

#[tauri::command]
pub async fn open_stored_book(app: tauri::AppHandle, relative_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_stored_book_sync(&app, &relative_path))
        .await
        .map_err(|_| "Error interno al abrir el libro externamente.".to_string())?
}

#[tauri::command]
pub async fn reveal_stored_book(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || reveal_stored_book_sync(&app, &relative_path))
        .await
        .map_err(|_| "Error interno al revelar el archivo.".to_string())?
}

#[tauri::command]
pub async fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let url_clone = url;
    tauri::async_runtime::spawn_blocking(move || open_external_url_sync(&app, &url_clone))
        .await
        .map_err(|_| "Error interno al abrir el enlace en el navegador.".to_string())?
}

#[tauri::command]
pub async fn pick_importable_files(
    app: tauri::AppHandle,
    approved: tauri::State<'_, ApprovedImportPaths>,
) -> Result<Vec<String>, String> {
    pick_importable_files_service(app, approved.inner()).await
}

#[tauri::command]
pub async fn import_book_file(
    app: tauri::AppHandle,
    approved: tauri::State<'_, ApprovedImportPaths>,
    db: tauri::State<'_, DbState>,
    source_path: String,
    item_id: String,
    batch_hashes: Option<Vec<String>>,
) -> Result<ImportedFileReport, String> {
    import_book_file_service(
        app,
        approved.inner().clone(),
        db.inner().clone(),
        source_path,
        item_id,
        batch_hashes,
    )
    .await
}

#[tauri::command]
pub async fn export_markdown_file(
    app: tauri::AppHandle,
    suggested_filename: String,
    content: String,
) -> Result<Option<String>, String> {
    export_markdown_file_service(app, suggested_filename, content).await
}

#[tauri::command]
pub async fn export_obsidian_vault_from_db(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<Option<VaultExportReport>, AppError> {
    export_obsidian_vault_from_db_service(app, state.inner().clone()).await
}

#[tauri::command]
pub async fn export_anki_tsv_from_db(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    item_id: Option<String>,
    suggested_filename: Option<String>,
) -> Result<Option<AnkiExportReport>, AppError> {
    export_anki_tsv_from_db_service(app, state.inner().clone(), item_id, suggested_filename).await
}

#[tauri::command]
pub async fn backup_database(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<Option<BackupReport>, AppError> {
    backup_database_service(app, state.inner().clone()).await
}

#[tauri::command]
pub async fn backup_full_library(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<Option<FullBackupReport>, AppError> {
    backup_full_library_service(app, state.inner().clone()).await
}

#[tauri::command]
pub async fn pick_and_inspect_backup(
    app: tauri::AppHandle,
    pending: tauri::State<'_, PendingRestoreState>,
) -> Result<Option<BackupInspectReport>, AppError> {
    pick_and_inspect_backup_service(app, pending.inner().clone()).await
}

#[tauri::command]
pub async fn restore_backup(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    pending: tauri::State<'_, PendingRestoreState>,
    restore_token: String,
) -> Result<RestoreReport, AppError> {
    restore_backup_service(
        app,
        state.inner().clone(),
        pending.inner().clone(),
        restore_token,
    )
    .await
}

#[tauri::command]
pub async fn get_storage_usage(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
) -> Result<StorageUsageReport, AppError> {
    let pool = state.inner().clone();
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::io("No se pudo resolver el directorio local de datos."))?;
    let app_config = app
        .path()
        .app_config_dir()
        .map_err(|_| AppError::io("No se pudo resolver el directorio local de configuración."))?;
    tauri::async_runtime::spawn_blocking(move || {
        compute_storage_usage(&pool, &app_data, &app_config)
    })
    .await
    .map_err(|_| AppError::internal("Error interno calculando uso de almacenamiento."))?
}

#[tauri::command]
pub async fn open_data_directory(app: tauri::AppHandle) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || open_data_directory_sync(&app))
        .await
        .map_err(|_| AppError::internal("Error interno abriendo la carpeta de datos."))?
}

#[tauri::command]
pub async fn epub_extract_metadata(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<EpubMetadataReport, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let books_dir = app
            .path()
            .app_data_dir()
            .map_err(|_| AppError::internal("No se pudo localizar el directorio de datos."))?
            .join("books");
        extract_epub_metadata(&books_dir, &relative_path)
    })
    .await
    .map_err(|_| AppError::internal("Error interno leyendo metadatos del EPUB."))?
}

#[tauri::command]
pub async fn epub_read_cover_image(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<tauri::ipc::Response, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let books_dir = app
            .path()
            .app_data_dir()
            .map_err(|_| AppError::internal("No se pudo localizar el directorio de datos."))?
            .join("books");
        let cover = read_epub_cover_image(&books_dir, &relative_path)?;
        Ok(match cover {
            Some((bytes, _)) => tauri::ipc::Response::new(bytes),
            None => tauri::ipc::Response::new(Vec::new()),
        })
    })
    .await
    .map_err(|_| AppError::internal("Error interno leyendo portada del EPUB."))?
}

#[tauri::command]
pub async fn epub_open_book(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<EpubBookManifest, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let books_dir = app
            .path()
            .app_data_dir()
            .map_err(|_| AppError::internal("No se pudo localizar el directorio de datos."))?
            .join("books");
        open_epub_book(&books_dir, &relative_path)
    })
    .await
    .map_err(|_| AppError::internal("Error interno abriendo estructura del EPUB."))?
}

#[tauri::command]
pub async fn epub_get_chapter(
    app: tauri::AppHandle,
    relative_path: String,
    chapter_index: i64,
) -> Result<EpubChapterPayload, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let books_dir = app
            .path()
            .app_data_dir()
            .map_err(|_| AppError::internal("No se pudo localizar el directorio de datos."))?
            .join("books");
        read_epub_chapter(&books_dir, &relative_path, chapter_index)
    })
    .await
    .map_err(|_| AppError::internal("Error interno leyendo capítulo del EPUB."))?
}

#[tauri::command]
pub async fn web_fetch_article_html(url: String) -> Result<FetchedWebPage, AppError> {
    fetch_web_article_html_service(url).await
}

#[tauri::command]
pub async fn web_fetch_image_preview(url: String) -> Result<tauri::ipc::Response, AppError> {
    let bytes = fetch_web_image_preview_service(url).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn save_web_article_epub(
    app: tauri::AppHandle,
    input: SaveWebArticleEpubInput,
) -> Result<SavedWebArticleEpubReport, AppError> {
    save_web_article_epub_service(app, input).await
}
