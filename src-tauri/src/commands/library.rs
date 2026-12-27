use crate::db::dto::{
    Bookmark, BookmarkWithItem, CreateBookmarkInput, CreateHighlightInput, CreateItemInput,
    CreateShelfInput, CreateTagInput, FtsSearchResult, Highlight, HighlightWithItem,
    ItemFilePathsRow, ItemFilter, LibraryBootstrapPayload, LibraryItem, LibraryItemWithRelations,
    LibraryViewSnapshotPayload, NavigationCounts, SaveReadingProgressInput, Shelf, ShelfWithCount,
    Tag, TagWithCount, UpdateBookmarkInput, UpdateHighlightInput, UpdateItemInput,
    UpdateShelfInput, UpdateTagInput,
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

fn compute_library_view_snapshot(
    tx: &rusqlite::Transaction<'_>,
    filter: &ItemFilter,
    include_notes: bool,
) -> Result<LibraryViewSnapshotPayload, AppError> {
    let parts = repos::items::build_filter_sql(filter)?;
    let items = if parts.empty_result {
        Vec::new()
    } else {
        repos::items::list_items_with_relations_opts(
            tx,
            parts,
            filter.sort_by.as_deref(),
            filter.recent_only.unwrap_or(false),
            filter.limit,
            include_notes,
        )?
    };
    let (counts_by_type, counts_by_status) =
        repos::items::get_item_type_and_status_counts(tx, filter)?;
    Ok(LibraryViewSnapshotPayload {
        items,
        counts_by_type,
        counts_by_status,
    })
}

fn compute_library_bootstrap(
    tx: &rusqlite::Transaction<'_>,
    mut filter: ItemFilter,
    local_date: Option<&str>,
    include_notes: bool,
) -> Result<LibraryBootstrapPayload, AppError> {
    let (raw_shelves, shelf_links) = repos::shelves::list_shelves_raw(tx)?;
    let needs_descendants = filter.shelf_ids.as_ref().is_none_or(|ids| ids.is_empty());
    if needs_descendants {
        if let Some(ref shelf_id) = filter.shelf_id {
            if !shelf_id.is_empty() {
                filter.shelf_ids = Some(repos::shelves::expand_shelf_descendants(
                    &raw_shelves,
                    shelf_id,
                ));
            }
        }
    }
    let shelves = repos::shelves::aggregate_shelf_counts(raw_shelves, shelf_links);
    let tags = repos::tags::list_tags_with_counts(tx)?;
    let nav_counts = repos::items::get_navigation_counts(tx, local_date)?;
    let has_sample = repos::items::has_sample_items(tx)?;
    let view = compute_library_view_snapshot(tx, &filter, include_notes)?;

    Ok(LibraryBootstrapPayload {
        shelves,
        tags,
        nav_counts,
        has_sample,
        items: view.items,
        counts_by_type: view.counts_by_type,
        counts_by_status: view.counts_by_status,
    })
}

#[tauri::command]
pub async fn db_bootstrap_library(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
    local_date: Option<String>,
    include_notes: Option<bool>,
) -> Result<LibraryBootstrapPayload, AppError> {
    let f = filter.unwrap_or_default();
    let inc_notes = include_notes.unwrap_or(true);
    state
        .run_read_tx(move |tx| compute_library_bootstrap(tx, f, local_date.as_deref(), inc_notes))
        .await
}

#[tauri::command]
pub async fn db_get_library_view_snapshot(
    state: tauri::State<'_, DbState>,
    filter: Option<ItemFilter>,
    include_notes: Option<bool>,
) -> Result<LibraryViewSnapshotPayload, AppError> {
    let f = filter.unwrap_or_default();
    let inc_notes = include_notes.unwrap_or(true);
    state
        .run_read_tx(move |tx| compute_library_view_snapshot(tx, &f, inc_notes))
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn bootstrap_and_view_snapshot_expand_shelves_strip_notes_and_match_counts() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO shelves (id, name, parent_id, category, sort_order)
                 VALUES ('root', 'Root', NULL, 'project', 1),
                        ('child', 'Child', 'root', 'project', 2)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO tags (id, name, color) VALUES ('tag1', 'Rust', '#d4a373')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO items (id, title, author, type, status, file_path, file_format, notes)
                 VALUES ('i1', 'A', 'Auth', 'book', 'reading', 'books/i1.pdf', 'pdf', 'secret long notes'),
                        ('i2', 'B', 'Auth', 'paper', 'inbox', 'books/i2.pdf', 'pdf', 'more notes'),
                        ('i3', 'C', 'Auth', 'book', 'finished', 'books/i3.epub', 'epub', 'outside shelf')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO item_shelves (item_id, shelf_id) VALUES ('i1', 'child'), ('i2', 'root')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO item_tags (item_id, tag_id) VALUES ('i1', 'tag1')",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        pool.with_read_tx(|tx| {
            // Auto-expands descendant shelf 'child' when shelf_id='root' and shelf_ids is None,
            // and omits notes blob when include_notes=false.
            let boot = compute_library_bootstrap(
                tx,
                ItemFilter {
                    shelf_id: Some("root".to_string()),
                    status: Some("reading".to_string()),
                    ..Default::default()
                },
                Some("2026-12-26"),
                false,
            )?;
            assert_eq!(boot.shelves.len(), 2);
            assert_eq!(boot.tags.len(), 1);
            assert_eq!(boot.nav_counts.all, 3);
            assert_eq!(boot.nav_counts.inbox, 1);
            assert!(!boot.has_sample);
            assert_eq!(boot.items.len(), 1);
            assert_eq!(boot.items[0].item.id, "i1");
            assert!(boot.items[0].item.notes.is_empty());
            assert_eq!(boot.items[0].shelf_ids, vec!["child"]);
            assert_eq!(boot.items[0].tag_ids, vec!["tag1"]);

            // counts_by_type respects status='reading' (only i1: book)
            assert_eq!(boot.counts_by_type.get("all").copied(), Some(1));
            assert_eq!(boot.counts_by_type.get("book").copied(), Some(1));
            assert_eq!(boot.counts_by_type.get("paper").copied(), Some(0));

            // counts_by_status ignores status='reading' (both i1: reading and i2: inbox on root+child)
            assert_eq!(boot.counts_by_status.get("all").copied(), Some(2));
            assert_eq!(boot.counts_by_status.get("reading").copied(), Some(1));
            assert_eq!(boot.counts_by_status.get("inbox").copied(), Some(1));

            // Snapshot with include_notes=true preserves notes and matches individual queries
            let filter_all = ItemFilter::default();
            let snap = compute_library_view_snapshot(tx, &filter_all, true)?;
            assert_eq!(snap.items.len(), 3);
            assert!(snap
                .items
                .iter()
                .any(|x| x.item.id == "i1" && x.item.notes == "secret long notes"));
            let type_ref = repos::items::get_item_counts_by_type(tx, filter_all.clone())?;
            let status_ref = repos::items::get_item_counts_by_status(tx, filter_all)?;
            assert_eq!(snap.counts_by_type, type_ref);
            assert_eq!(snap.counts_by_status, status_ref);
            Ok(())
        })
        .unwrap();
    }
}
