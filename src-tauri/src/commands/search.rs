use crate::db::dto::{
    BookContentSearchResponse, BookIndexStatus, BookIndexSummary, CommandPaletteSearchPayload,
    ReplaceBookContentInput, UnindexedBookCandidate,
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
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        repos::book_content::prepare_book_content_index(input)
    })
    .await
    .map_err(|_| AppError::internal("Error interno preparando índice del libro."))??;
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

    let prepared = tauri::async_runtime::spawn_blocking(move || {
        let books_dir = app
            .path()
            .app_data_dir()
            .map_err(|_| AppError::internal("No se pudo localizar el directorio de datos."))?
            .join("books");
        let sections = extract_epub_index_sections(&books_dir, &relative_path)?;
        let status = if sections.is_empty() {
            Some("empty".to_string())
        } else {
            Some("indexed".to_string())
        };
        repos::book_content::prepare_book_content_index(ReplaceBookContentInput {
            item_id,
            sections,
            status,
            error_message: None,
        })
    })
    .await
    .map_err(|_| AppError::internal("Error interno extrayendo y preparando texto del EPUB."))??;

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
    let pool = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Release the ReaderPool connection immediately after SQLite fetch, before zstd/snippet work.
        let batch = pool.with_read_tx(|tx| {
            repos::book_content::fetch_book_content_search_rows(
                tx,
                &query,
                item_id.as_deref(),
                file_format.as_deref(),
                item_type.as_deref(),
                limit,
                offset,
            )
        })?;
        repos::book_content::materialize_book_content_search_response(batch)
    })
    .await
    .map_err(|_| AppError::internal("Error interno ejecutando búsqueda full-text."))?
}

fn execute_command_palette_search(
    pool: &crate::db::DbPool,
    query: &str,
    items_limit: Option<i64>,
    highlights_limit: Option<i64>,
    bookmarks_limit: Option<i64>,
    content_limit: Option<i64>,
) -> Result<CommandPaletteSearchPayload, AppError> {
    // Run enabled FTS5 queries in a single read snapshot and release the reader BEFORE zstd decompression.
    let (items, highlights, bookmarks, raw_content) = pool.with_read_tx(|tx| {
        let items = if matches!(items_limit, Some(v) if v <= 0) {
            Vec::new()
        } else {
            repos::items::search_items_fts(tx, query, items_limit)?
        };
        let highlights = if matches!(highlights_limit, Some(v) if v <= 0) {
            Vec::new()
        } else {
            repos::highlights::search_highlights_fts(tx, query, None, None, highlights_limit)?
        };
        let bookmarks = if matches!(bookmarks_limit, Some(v) if v <= 0) {
            Vec::new()
        } else {
            repos::bookmarks::search_bookmarks_fts(tx, query, None, bookmarks_limit)?
        };
        let raw_content = if matches!(content_limit, Some(v) if v <= 0) {
            None
        } else {
            Some(repos::book_content::fetch_book_content_search_rows(
                tx,
                query,
                None,
                None,
                None,
                content_limit,
                Some(0),
            )?)
        };
        Ok((items, highlights, bookmarks, raw_content))
    })?;
    let book_content = match raw_content {
        Some(batch) => repos::book_content::materialize_book_content_search_response(batch)?,
        None => BookContentSearchResponse {
            hits: Vec::new(),
            total_hits: 0,
            matched_books: 0,
        },
    };
    Ok(CommandPaletteSearchPayload {
        items,
        highlights,
        bookmarks,
        book_content,
    })
}

#[tauri::command]
pub async fn db_command_palette_search(
    state: tauri::State<'_, DbState>,
    query: String,
    items_limit: Option<i64>,
    highlights_limit: Option<i64>,
    bookmarks_limit: Option<i64>,
    content_limit: Option<i64>,
) -> Result<CommandPaletteSearchPayload, AppError> {
    let pool = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        execute_command_palette_search(
            &pool,
            &query,
            items_limit,
            highlights_limit,
            bookmarks_limit,
            content_limit,
        )
    })
    .await
    .map_err(|_| AppError::internal("Error interno ejecutando búsqueda global."))?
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::dto::BookContentSectionInput;
    use crate::db::DbPool;

    #[test]
    fn command_palette_search_combines_all_four_fts_domains_and_releases_reader() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write_tx(|tx| {
            tx.execute(
                "INSERT INTO items (id, title, author, type, file_path, file_format, notes)
                 VALUES ('i1', 'Arquitectura Local', 'Autora', 'book', 'books/i1.pdf', 'pdf', 'resumen')",
                [],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color)
                 VALUES ('h1', 'i1', 'Arquitectura sin nube', '', 4, 'amber')",
                [],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO bookmarks (id, item_id, page_number, title, note)
                 VALUES ('bm1', 'i1', 4, 'Arquitectura', 'nota')",
                [],
            )
            .unwrap();
            let prepared = repos::book_content::prepare_book_content_index(ReplaceBookContentInput {
                item_id: "i1".to_string(),
                sections: vec![BookContentSectionInput {
                    page_number: 4,
                    section_title: Some("Cap 1".to_string()),
                    content: "La arquitectura local-first protege los datos.".to_string(),
                }],
                status: Some("indexed".to_string()),
                error_message: None,
            })?;
            repos::book_content::apply_prepared_book_content_index(tx, prepared)?;
            Ok(())
        })
        .unwrap();

        let payload = execute_command_palette_search(
            &pool,
            "arquitectura",
            Some(5),
            Some(5),
            Some(5),
            Some(5),
        )
        .unwrap();
        assert_eq!(payload.items.len(), 1);
        assert_eq!(payload.highlights.len(), 1);
        assert_eq!(payload.bookmarks.len(), 1);
        assert_eq!(payload.book_content.total_hits, 1);
        assert!(payload.book_content.hits[0].snippet.contains('\u{E000}'));

        // Zero limits MUST skip queries instead of falling back to default clamp_limit(50).
        let skipped = execute_command_palette_search(
            &pool,
            "arquitectura",
            Some(5),
            Some(0),
            Some(0),
            Some(0),
        )
        .unwrap();
        assert_eq!(skipped.items.len(), 1);
        assert!(skipped.highlights.is_empty());
        assert!(skipped.bookmarks.is_empty());
        assert_eq!(skipped.book_content.total_hits, 0);
        assert!(skipped.book_content.hits.is_empty());
    }
}
