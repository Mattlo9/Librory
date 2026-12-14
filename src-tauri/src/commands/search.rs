use crate::db::dto::{
    BookContentSearchResponse, BookIndexStatus, BookIndexSummary, ReplaceBookContentInput,
    UnindexedBookCandidate,
};
use crate::db::{repos, DbState};
use crate::error::AppError;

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
