use crate::db::dto::{
    BookContentSearchResponse, BookIndexStatus, BookIndexSummary, ReplaceBookContentInput,
    UnindexedBookCandidate,
};
use crate::db::{repos, DbState};
use crate::error::AppError;
use crate::services::epub::extract_epub_index_sections;
use crate::validation::validate_item_id;
use tauri::Manager;

#[tauri::command]
pub async fn db_replace_book_content_index(
    state: tauri::State<'_, DbState>,
    input: ReplaceBookContentInput,
) -> Result<BookIndexStatus, AppError> {
    let prepared = repos::book_content::prepare_book_content_index(input)?;
    state
        .run_write_tx(move |tx| {
            repos::book_content::apply_prepared_book_content_index(tx, prepared)
        })
        .await
}

#[tauri::command]
pub async fn db_index_epub_book(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    item_id: String,
    relative_path: String,
) -> Result<BookIndexStatus, AppError> {
    validate_item_id(&item_id).map_err(AppError::validation)?;

    let sections = tauri::async_runtime::spawn_blocking(move || {
        let books_dir = app
            .path()
            .app_data_dir()
            .map_err(|_| AppError::internal("No se pudo localizar el directorio de datos."))?
            .join("books");
        extract_epub_index_sections(&books_dir, &relative_path)
    })
    .await
    .map_err(|_| AppError::internal("Error interno extrayendo texto del EPUB."))??;

    let status = if sections.is_empty() {
        Some("empty".to_string())
    } else {
        Some("indexed".to_string())
    };
    let prepared = repos::book_content::prepare_book_content_index(ReplaceBookContentInput {
        item_id,
        sections,
        status,
        error_message: None,
    })?;

    state
        .run_write_tx(move |tx| {
            repos::book_content::apply_prepared_book_content_index(tx, prepared)
        })
        .await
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
) -> Result<BookContentSearchResponse, AppError> {
    state
        .run_read_tx(move |tx| {
            repos::book_content::search_book_content_fts(
                tx,
                &query,
                item_id.as_deref(),
                file_format.as_deref(),
                item_type.as_deref(),
                limit,
                offset,
            )
        })
        .await
}

#[tauri::command]
pub async fn db_get_book_index_summary(
    state: tauri::State<'_, DbState>,
) -> Result<BookIndexSummary, AppError> {
    state
        .run_read_tx(repos::book_content::get_book_index_summary)
        .await
}

#[tauri::command]
pub async fn db_get_item_index_status(
    state: tauri::State<'_, DbState>,
    item_id: String,
) -> Result<Option<BookIndexStatus>, AppError> {
    state
        .run_read(move |conn| repos::book_content::get_item_index_status(conn, &item_id))
        .await
}

#[tauri::command]
pub async fn db_list_unindexed_local_books(
    state: tauri::State<'_, DbState>,
    include_errors: Option<bool>,
    include_all: Option<bool>,
    limit: Option<i64>,
) -> Result<Vec<UnindexedBookCandidate>, AppError> {
    let err_flag = include_errors.unwrap_or(false);
    let all_flag = include_all.unwrap_or(false);
    state
        .run_read(move |conn| {
            repos::book_content::list_unindexed_local_books(conn, err_flag, all_flag, limit)
        })
        .await
}
