use crate::db::dto::{
    Bookmark, BookmarkWithItem, CreateBookmarkInput, CreateHighlightInput, CreateItemInput,
    CreateShelfInput, CreateTagInput, FtsSearchResult, Highlight, HighlightWithItem,
    ItemFilePathsRow, ItemFilter, LibraryItem, LibraryItemWithRelations, NavigationCounts,
    SaveReadingProgressInput, Shelf, ShelfWithCount, Tag, TagWithCount, UpdateBookmarkInput,
    UpdateHighlightInput, UpdateItemInput, UpdateShelfInput, UpdateTagInput,
};
use crate::db::{repos, DbState};
use crate::error::AppError;
use crate::services::items_lifecycle;
use std::collections::HashMap;
use tauri::Manager;

// ============================================================================
// Book / Item Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_items(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
) -> Result<Vec<LibraryItem>, AppError> {
    let f = filter.unwrap_or_default();
    let parts = repos::items::build_filter_sql(&f)?;
    if parts.empty_result {
        return Ok(Vec::new());
    }
    let sort_by = f.sort_by;
    let recent_only = f.recent_only.unwrap_or(false);
    let limit = f.limit;

    state
        .run_read(move |conn| {
            repos::items::query_list_items_with_parts(
                conn,
                parts,
                sort_by.as_deref(),
                recent_only,
                limit,
            )
        })
        .await
}

#[tauri::command]
pub async fn db_list_items_with_relations(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
) -> Result<Vec<LibraryItemWithRelations>, AppError> {
    let f = filter.unwrap_or_default();
    let parts = repos::items::build_filter_sql(&f)?;
    if parts.empty_result {
        return Ok(Vec::new());
    }
    let sort_by = f.sort_by;
    let recent_only = f.recent_only.unwrap_or(false);
    let limit = f.limit;

    state
        .run_read_tx(move |tx| {
            repos::items::list_items_with_relations(
                tx,
                parts,
                sort_by.as_deref(),
                recent_only,
                limit,
            )
        })
        .await
}

#[tauri::command]
pub async fn db_get_item_with_relations_by_id(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<Option<LibraryItemWithRelations>, AppError> {
    state
        .run_read_tx(move |tx| repos::items::get_item_with_relations_by_id(tx, &id))
        .await
}

#[tauri::command]
pub async fn db_find_items_by_source_url(
    state: tauri::State<'_, DbState>,
    source_url: String,
) -> Result<Vec<LibraryItem>, AppError> {
    state
        .run_read(move |conn| repos::items::find_items_by_source_url(conn, &source_url))
        .await
}

#[tauri::command]
pub async fn db_create_item(
    state: tauri::State<'_, DbState>,
    input: CreateItemInput,
) -> Result<LibraryItem, AppError> {
    let prepared = repos::items::prepare_create_item(input)?;
    state
        .run_write(move |conn| repos::items::create_item(conn, prepared))
        .await
}

#[tauri::command]
pub async fn db_update_item(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateItemInput,
) -> Result<Option<LibraryItem>, AppError> {
    state
        .run_write(move |conn| repos::items::update_item(conn, &id, patch))
        .await
}

#[tauri::command]
pub async fn db_bulk_update_items_status(
    state: tauri::State<'_, DbState>,
    ids: Vec<String>,
    status: String,
) -> Result<(), AppError> {
    state
        .run_write_tx(move |tx| repos::items::bulk_update_items_status(tx, ids, &status))
        .await
}

#[tauri::command]
pub async fn db_bulk_delete_items(
    app: tauri::AppHandle,
    state: tauri::State<'_, DbState>,
    ids: Vec<String>,
) -> Result<Vec<ItemFilePathsRow>, AppError> {
    let pool = state.inner().clone();
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::io("No se pudo resolver el directorio local de almacenamiento."))?;
    tauri::async_runtime::spawn_blocking(move || {
        items_lifecycle::delete_items_with_files(&pool, &app_data, ids)
    })
    .await
    .map_err(|_| AppError::internal("Error interno eliminando recursos."))?
}

#[tauri::command]
pub async fn db_save_reading_progress(
    state: tauri::State<'_, DbState>,
    input: SaveReadingProgressInput,
) -> Result<Option<LibraryItem>, AppError> {
    state
        .run_write_tx(move |tx| repos::items::save_reading_progress(tx, input))
        .await
}

#[tauri::command]
pub async fn db_search_items_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    limit: Option<i64>,
) -> Result<Vec<FtsSearchResult>, AppError> {
    state
        .run_read(move |conn| repos::items::search_items_fts(conn, &query, limit))
        .await
}

#[tauri::command]
pub async fn db_get_item_counts_by_type(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
) -> Result<HashMap<String, i64>, AppError> {
    let f = filter.unwrap_or_default();
    state
        .run_read(move |conn| repos::items::get_item_counts_by_type(conn, f))
        .await
}

#[tauri::command]
pub async fn db_get_item_counts_by_status(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
) -> Result<HashMap<String, i64>, AppError> {
    let f = filter.unwrap_or_default();
    state
        .run_read(move |conn| repos::items::get_item_counts_by_status(conn, f))
        .await
}

#[tauri::command]
pub async fn db_get_navigation_counts(
    state: tauri::State<'_, DbState>,
    local_date: Option<String>,
) -> Result<NavigationCounts, AppError> {
    state
        .run_read(move |conn| repos::items::get_navigation_counts(conn, local_date.as_deref()))
        .await
}

#[tauri::command]
pub async fn db_has_sample_items(state: tauri::State<'_, DbState>) -> Result<bool, AppError> {
    state.run_read(repos::items::has_sample_items).await
}

// ============================================================================
// Shelf Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_shelves_with_counts(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<ShelfWithCount>, AppError> {
    let (shelves, links) = state.run_read_tx(repos::shelves::list_shelves_raw).await?;
    Ok(repos::shelves::aggregate_shelf_counts(shelves, links))
}

#[tauri::command]
pub async fn db_create_shelf(
    state: tauri::State<'_, DbState>,
    input: CreateShelfInput,
) -> Result<Shelf, AppError> {
    state
        .run_write(move |conn| repos::shelves::create_shelf(conn, input))
        .await
}

#[tauri::command]
pub async fn db_update_shelf(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateShelfInput,
) -> Result<Option<Shelf>, AppError> {
    let prepared = repos::shelves::prepare_shelf_update(&id, patch)?;
    state
        .run_write_tx(move |tx| repos::shelves::apply_shelf_update(tx, &id, prepared))
        .await
}

#[tauri::command]
pub async fn db_delete_shelf(state: tauri::State<'_, DbState>, id: String) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::shelves::delete_shelf(conn, &id))
        .await
}

#[tauri::command]
pub async fn db_assign_item_to_shelf(
    state: tauri::State<'_, DbState>,
    item_id: String,
    shelf_id: String,
) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::shelves::assign_item_to_shelf(conn, &item_id, &shelf_id))
        .await
}

#[tauri::command]
pub async fn db_remove_item_from_shelf(
    state: tauri::State<'_, DbState>,
    item_id: String,
    shelf_id: String,
) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::shelves::remove_item_from_shelf(conn, &item_id, &shelf_id))
        .await
}

#[tauri::command]
pub async fn db_bulk_assign_items_to_shelf(
    state: tauri::State<'_, DbState>,
    item_ids: Vec<String>,
    shelf_id: String,
) -> Result<(), AppError> {
    state
        .run_write_tx(move |tx| repos::shelves::bulk_assign_items_to_shelf(tx, item_ids, &shelf_id))
        .await
}

#[tauri::command]
pub async fn db_bulk_remove_items_from_shelf(
    state: tauri::State<'_, DbState>,
    item_ids: Vec<String>,
    shelf_id: String,
) -> Result<(), AppError> {
    state
        .run_write_tx(move |tx| {
            repos::shelves::bulk_remove_items_from_shelf(tx, item_ids, &shelf_id)
        })
        .await
}

// ============================================================================
// Tag Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_tags_with_counts(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<TagWithCount>, AppError> {
    state.run_read(repos::tags::list_tags_with_counts).await
}

#[tauri::command]
pub async fn db_create_tag(
    state: tauri::State<'_, DbState>,
    input: CreateTagInput,
) -> Result<Tag, AppError> {
    state
        .run_write(move |conn| repos::tags::create_tag(conn, input))
        .await
}

#[tauri::command]
pub async fn db_update_tag(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateTagInput,
) -> Result<Option<Tag>, AppError> {
    state
        .run_write(move |conn| repos::tags::update_tag(conn, &id, patch))
        .await
}

#[tauri::command]
pub async fn db_delete_tag(state: tauri::State<'_, DbState>, id: String) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::tags::delete_tag(conn, &id))
        .await
}

#[tauri::command]
pub async fn db_assign_tag_to_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
    tag_id: String,
) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::tags::assign_tag_to_item(conn, &item_id, &tag_id))
        .await
}

#[tauri::command]
pub async fn db_remove_tag_from_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
    tag_id: String,
) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::tags::remove_tag_from_item(conn, &item_id, &tag_id))
        .await
}

// ============================================================================
// Highlight Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_highlights_with_items(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<HighlightWithItem>, AppError> {
    state
        .run_read(repos::highlights::list_highlights_with_items)
        .await
}

#[tauri::command]
pub async fn db_list_highlights_by_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
) -> Result<Vec<Highlight>, AppError> {
    state
        .run_read(move |conn| repos::highlights::list_highlights_by_item(conn, &item_id))
        .await
}

#[tauri::command]
pub async fn db_create_highlight(
    state: tauri::State<'_, DbState>,
    input: CreateHighlightInput,
) -> Result<Highlight, AppError> {
    state
        .run_write(move |conn| repos::highlights::insert_highlight(conn, input))
        .await
}

#[tauri::command]
pub async fn db_update_highlight(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateHighlightInput,
) -> Result<Option<Highlight>, AppError> {
    state
        .run_write(move |conn| repos::highlights::update_highlight(conn, &id, patch))
        .await
}

#[tauri::command]
pub async fn db_search_highlights_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    color: Option<String>,
    item_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<HighlightWithItem>, AppError> {
    state
        .run_read(move |conn| {
            repos::highlights::search_highlights_fts(
                conn,
                &query,
                color.as_deref(),
                item_id.as_deref(),
                limit,
            )
        })
        .await
}

#[tauri::command]
pub async fn db_delete_highlight(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::highlights::delete_highlight(conn, &id))
        .await
}

// ============================================================================
// Bookmark Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_bookmarks_by_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
) -> Result<Vec<Bookmark>, AppError> {
    state
        .run_read(move |conn| repos::bookmarks::list_bookmarks_by_item(conn, &item_id))
        .await
}

#[tauri::command]
pub async fn db_list_bookmarks_with_items(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<BookmarkWithItem>, AppError> {
    state
        .run_read(repos::bookmarks::list_bookmarks_with_items)
        .await
}

#[tauri::command]
pub async fn db_create_bookmark(
    state: tauri::State<'_, DbState>,
    input: CreateBookmarkInput,
) -> Result<Bookmark, AppError> {
    state
        .run_write(move |conn| repos::bookmarks::insert_bookmark(conn, input))
        .await
}

#[tauri::command]
pub async fn db_update_bookmark(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateBookmarkInput,
) -> Result<Option<Bookmark>, AppError> {
    state
        .run_write(move |conn| repos::bookmarks::update_bookmark(conn, &id, patch))
        .await
}

#[tauri::command]
pub async fn db_delete_bookmark(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::bookmarks::delete_bookmark(conn, &id))
        .await
}

#[tauri::command]
pub async fn db_search_bookmarks_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    item_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<BookmarkWithItem>, AppError> {
    state
        .run_read(move |conn| {
            repos::bookmarks::search_bookmarks_fts(conn, &query, item_id.as_deref(), limit)
        })
        .await
}

// ============================================================================
// Sample Library Commands
// ============================================================================

#[tauri::command]
pub async fn db_seed_sample_library(
    state: tauri::State<'_, DbState>,
    local_date: Option<String>,
) -> Result<(), AppError> {
    let payload = repos::seed::default_sample_seed_payload(local_date);
    let item_paths = repos::seed::validate_seed_payload(&payload)?;
    state
        .run_write_tx(move |tx| repos::seed::seed_sample_library(tx, &payload, &item_paths))
        .await
}

#[tauri::command]
pub async fn db_clear_sample_library(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<String>, AppError> {
    state
        .run_write(move |conn| repos::seed::clear_sample_library_items(conn))
        .await
}
