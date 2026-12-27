mod commands;
mod db;
mod error;
mod services;
mod srs;
mod time;
mod validation;

use tauri::{DragDropEvent, Manager, RunEvent, WindowEvent};
use url::Url;

/// Allows navigation ONLY to the bundled local Tauri origin (plus Vite dev origin in debug builds)
/// and `about:blank` (used by PDF print framing), blocking arbitrary external WebView hijacks.
fn is_allowed_webview_url(url: &Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost") && url.port().is_none(),
        "http" | "https" => {
            let host = url.host_str().unwrap_or_default();
            if host == "tauri.localhost" {
                return url.port().is_none();
            }
            if cfg!(debug_assertions)
                && url.scheme() == "http"
                && (host == "localhost" || host == "127.0.0.1")
                && url.port() == Some(1420)
            {
                return true;
            }
            false
        }
        "about" => url.as_str() == "about:blank",
        _ => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let nav_guard = tauri::plugin::Builder::<tauri::Wry, ()>::new("librory-nav-guard")
        .on_navigation(|_webview, url| is_allowed_webview_url(url))
        .build();

    let builder = tauri::Builder::default()
        .plugin(nav_guard)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .register_asynchronous_uri_scheme_protocol("librory-book", |ctx, request, responder| {
            let app_handle = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let response =
                    services::book_protocol::handle_book_protocol_request(&app_handle, &request);
                responder.respond(response);
            });
        })
        .manage(services::import::ApprovedImportPaths::default())
        .manage(services::backup::PendingRestoreState::default())
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                let approved = window
                    .app_handle()
                    .state::<services::import::ApprovedImportPaths>();
                approved.approve_dropped_paths(paths.clone());
            }
        })
        .invoke_handler(tauri::generate_handler![
            // Storage, import, export & safe opener commands
            commands::files::ensure_storage_directories,
            commands::files::read_book_file,
            commands::files::read_cover_file,
            commands::files::pick_cover_image,
            commands::files::read_dropped_cover_image,
            commands::files::write_cover_webp,
            commands::files::remove_stored_file,
            commands::files::gc_orphan_files,
            commands::files::open_stored_book,
            commands::files::reveal_stored_book,
            commands::files::open_external_url,
            commands::files::pick_importable_files,
            commands::files::import_book_file,
            commands::files::export_markdown_file,
            commands::files::export_obsidian_vault_from_db,
            commands::files::export_anki_tsv_from_db,
            commands::files::backup_database,
            commands::files::backup_full_library,
            commands::files::pick_and_inspect_backup,
            commands::files::restore_backup,
            commands::files::get_storage_usage,
            commands::files::open_data_directory,
            commands::files::epub_extract_metadata,
            commands::files::epub_read_cover_image,
            commands::files::epub_open_book,
            commands::files::epub_get_chapter,
            commands::files::web_fetch_article_html,
            commands::files::web_fetch_image_preview,
            commands::files::save_web_article_epub,
            // Library, Shelves, Tags & Highlights commands
            commands::library::db_list_items,
            commands::library::db_list_items_with_relations,
            commands::library::db_get_item_with_relations_by_id,
            commands::library::db_find_items_by_source_url,
            commands::library::db_create_item,
            commands::library::db_update_item,
            commands::library::db_bulk_update_items_status,
            commands::library::db_bulk_delete_items,
            commands::library::db_save_reading_progress,
            commands::library::db_search_items_fts,
            commands::library::db_get_item_counts_by_type,
            commands::library::db_get_item_counts_by_status,
            commands::library::db_get_navigation_counts,
            commands::library::db_bootstrap_library,
            commands::library::db_get_library_view_snapshot,
            commands::library::db_has_sample_items,
            commands::library::db_list_shelves_with_counts,
            commands::library::db_create_shelf,
            commands::library::db_update_shelf,
            commands::library::db_delete_shelf,
            commands::library::db_assign_item_to_shelf,
            commands::library::db_remove_item_from_shelf,
            commands::library::db_bulk_assign_items_to_shelf,
            commands::library::db_bulk_remove_items_from_shelf,
            commands::library::db_list_tags_with_counts,
            commands::library::db_create_tag,
            commands::library::db_update_tag,
            commands::library::db_delete_tag,
            commands::library::db_assign_tag_to_item,
            commands::library::db_remove_tag_from_item,
            commands::library::db_list_highlights_with_items,
            commands::library::db_list_highlights_by_item,
            commands::library::db_create_highlight,
            commands::library::db_update_highlight,
            commands::library::db_search_highlights_fts,
            commands::library::db_delete_highlight,
            commands::library::db_list_bookmarks_by_item,
            commands::library::db_list_bookmarks_with_items,
            commands::library::db_create_bookmark,
            commands::library::db_update_bookmark,
            commands::library::db_delete_bookmark,
            commands::library::db_search_bookmarks_fts,
            commands::library::db_seed_sample_library,
            commands::library::db_clear_sample_library,
            // Notes, Flashcards, Study Sessions & SQL Stats commands
            commands::study::db_list_notes_meta,
            commands::study::db_list_notes_with_items,
            commands::study::db_count_notes_by_item,
            commands::study::db_list_notes_by_item,
            commands::study::db_get_note_by_id,
            commands::study::db_list_note_backlinks,
            commands::study::db_search_notes_fts,
            commands::study::db_create_note,
            commands::study::db_update_note,
            commands::study::db_delete_note,
            commands::study::db_list_flashcards_with_items,
            commands::study::db_list_due_flashcards,
            commands::study::db_list_flashcard_highlight_ids,
            commands::study::db_search_flashcards_fts,
            commands::study::db_create_flashcard,
            commands::study::db_bulk_create_flashcards_from_highlights,
            commands::study::db_update_flashcard,
            commands::study::db_reset_flashcard_progress,
            commands::study::db_delete_flashcard,
            commands::study::db_review_flashcard,
            commands::study::db_get_flashcard_stats,
            commands::study::db_create_study_session,
            commands::study::db_list_pomodoro_book_options,
            commands::study::db_get_reading_stats,
            commands::study::db_get_activity_stats,
            commands::study::db_get_study_overview_stats,
            commands::study::db_get_study_evolution_stats,
            commands::study::db_get_stats_dashboard,
            // Book Full-Text Search & Indexing commands
            commands::search::db_replace_book_content_index,
            commands::search::db_index_epub_book,
            commands::search::db_search_book_content_fts,
            commands::search::db_command_palette_search,
            commands::search::db_get_book_index_summary,
            commands::search::db_get_item_index_status,
            commands::search::db_list_unindexed_local_books,
        ])
        .setup(|app| {
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            services::storage::ensure_local_storage(app.handle())?;
            let db_state = db::init_db(app.handle())?;
            app.manage(db_state.clone());

            if let Ok(app_data) = app.handle().path().app_data_dir() {
                std::thread::spawn(move || {
                    let _ = services::items_lifecycle::run_orphan_gc(&db_state, &app_data, 300);
                });
            }

            let window_config = app
                .config()
                .app
                .windows
                .first()
                .ok_or("Configuración de ventana principal no encontrada.")?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), window_config)?
                .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            Ok(())
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while running Librory application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(db) = app_handle.try_state::<db::DbState>() {
                db.shutdown_maintenance();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_guard_allows_only_local_app_origins() {
        assert!(is_allowed_webview_url(
            &Url::parse("tauri://localhost/").unwrap()
        ));
        assert!(is_allowed_webview_url(
            &Url::parse("http://tauri.localhost/index.html").unwrap()
        ));
        assert!(is_allowed_webview_url(
            &Url::parse("https://tauri.localhost/").unwrap()
        ));
        assert!(is_allowed_webview_url(&Url::parse("about:blank").unwrap()));

        assert!(!is_allowed_webview_url(
            &Url::parse("https://evil.example/phish").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("file:///C:/Windows/win.ini").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("javascript:alert(1)").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("data:text/html,<h1>hi</h1>").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("http://tauri.localhost:9999/").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("https://tauri.localhost:8443/").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("tauri://localhost:1234/").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("https://evil@tauri.localhost/").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("https://:pass@tauri.localhost/").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("tauri://user@localhost/").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("http://user:pass@localhost:1420/").unwrap()
        ));
        assert!(!is_allowed_webview_url(
            &Url::parse("https://localhost:1420/").unwrap()
        ));
        if cfg!(debug_assertions) {
            assert!(is_allowed_webview_url(
                &Url::parse("http://localhost:1420/").unwrap()
            ));
            assert!(is_allowed_webview_url(
                &Url::parse("http://127.0.0.1:1420/").unwrap()
            ));
        }
    }

    #[test]
    fn tauri_security_config_preserves_pdf_viewer_compatibility() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("valid tauri.conf.json");
        let security = &conf["app"]["security"];
        // Phase 3 removed @embedpdf/viewer (Preact), restoring freezePrototype hardening.
        assert_eq!(security["freezePrototype"], serde_json::Value::Bool(true));
        assert_eq!(
            conf["app"]["windows"][0]["create"],
            serde_json::Value::Bool(false)
        );
        assert_eq!(
            conf["plugins"]["updater"]["requireSignedVersion"],
            serde_json::Value::Bool(true)
        );
        let csp = security["csp"].as_str().expect("csp string");
        assert!(csp.contains("worker-src 'self' blob:"));
        assert!(csp.contains("'wasm-unsafe-eval'"));
        assert!(csp.contains("librory-book:"));
        assert!(csp.contains("http://librory-book.localhost"));
    }
}
