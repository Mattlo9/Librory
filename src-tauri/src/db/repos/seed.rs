use crate::db::dto::SeedSampleLibraryPayload;
use crate::db::repos::{
    clean_book_content_text, validate_file_format, validate_flashcard_type,
    validate_highlight_color, validate_item_status, validate_item_type, validate_shelf_category,
    MAX_BOOK_CONTENT_SECTION_CHARS,
};
use crate::error::AppError;
use crate::srs::DEFAULT_EASE_FACTOR;
use crate::time;
use crate::validation::{validate_hex_color, validate_iso_date_key, validate_item_file_path};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::HashMap;

pub fn validate_seed_payload(payload: &SeedSampleLibraryPayload) -> Result<Vec<String>, AppError> {
    for shelf in &payload.shelves {
        validate_shelf_category(&shelf.category)?;
    }
    for tag in &payload.tags {
        validate_hex_color(&tag.color).map_err(AppError::validation)?;
    }
    let mut item_paths = Vec::with_capacity(payload.items.len());
    for spec in &payload.items {
        validate_item_type(&spec.item_type)?;
        validate_item_status(&spec.status)?;
        validate_file_format(&spec.file_format)?;
        let file_path = format!("sample/{}.{}", spec.slug, spec.file_format);
        validate_item_file_path(&file_path).map_err(AppError::validation)?;
        item_paths.push(file_path);
    }
    for hl in &payload.highlights {
        validate_highlight_color(&hl.color)?;
    }
    for fc in &payload.flashcards {
        validate_flashcard_type(&fc.card_type)?;
        if let Some(p) = fc.page_number {
            if p <= 0 {
                return Err(AppError::validation(
                    "El número de página de la flashcard de ejemplo debe ser positivo.",
                ));
            }
        }
        if let Some(ref c) = fc.highlight_color {
            validate_highlight_color(c)?;
        }
    }
    for sec in &payload.content_sections {
        if sec.page_number <= 0 {
            return Err(AppError::validation(
                "El número de página de la sección de ejemplo debe ser positivo.",
            ));
        }
        if sec.content.trim().is_empty() {
            return Err(AppError::validation(
                "El contenido de la sección de ejemplo no puede estar vacío.",
            ));
        }
    }
    if let Some(ref d) = payload.local_date {
        validate_iso_date_key(d).map_err(AppError::validation)?;
    }
    Ok(item_paths)
}

pub fn seed_sample_library(
    tx: &Transaction<'_>,
    payload: &SeedSampleLibraryPayload,
    item_paths: &[String],
) -> Result<(), AppError> {
    let has_samples: bool = {
        let mut stmt = tx
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE file_path GLOB 'sample/*')")
            .map_err(|err| AppError::from_sqlite("Error verificando colección de ejemplo", err))?;
        stmt.query_row([], |r| r.get::<_, i64>(0))
            .map(|v| v != 0)
            .map_err(|err| AppError::from_sqlite("Error verificando colección de ejemplo", err))?
    };
    if has_samples {
        return Ok(());
    }

    let now = time::utc_now_iso();
    let mut shelf_id_by_key: HashMap<String, String> = HashMap::new();

    {
        let mut stmt_find_child = tx
            .prepare_cached(
                "SELECT id FROM shelves WHERE lower(name) = lower(?1) AND parent_id = ?2 LIMIT 1",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando estantería demo", err))?;
        let mut stmt_find_root = tx
            .prepare_cached(
                "SELECT id FROM shelves WHERE lower(name) = lower(?1) AND parent_id IS NULL LIMIT 1",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando estantería demo", err))?;
        let mut stmt_insert_shelf = tx
            .prepare_cached(
                "INSERT INTO shelves (id, name, parent_id, category, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando estantería demo", err))?;

        for shelf in &payload.shelves {
            let parent_id = shelf
                .parent_key
                .as_ref()
                .and_then(|pk| shelf_id_by_key.get(pk))
                .cloned();

            let existing_id: Option<String> = match &parent_id {
                Some(pid) => stmt_find_child
                    .query_row(params![shelf.name, pid], |r| r.get(0))
                    .optional()
                    .map_err(|err| AppError::from_sqlite("Error buscando estantería demo", err))?,
                None => stmt_find_root
                    .query_row(params![shelf.name], |r| r.get(0))
                    .optional()
                    .map_err(|err| AppError::from_sqlite("Error buscando estantería demo", err))?,
            };

            let resolved_id = match existing_id {
                Some(id) => id,
                None => {
                    let id = uuid::Uuid::new_v4().to_string();
                    stmt_insert_shelf
                        .execute(params![
                            id,
                            shelf.name,
                            parent_id,
                            shelf.category,
                            shelf.sort_order,
                            now,
                            now
                        ])
                        .map_err(|err| {
                            AppError::from_sqlite("Error insertando estantería demo", err)
                        })?;
                    id
                }
            };
            shelf_id_by_key.insert(shelf.key.clone(), resolved_id);
        }
    }

    let mut tag_id_by_key: HashMap<String, String> = HashMap::new();
    {
        let mut stmt_find_tag = tx
            .prepare_cached("SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE LIMIT 1")
            .map_err(|err| AppError::from_sqlite("Error preparando etiqueta demo", err))?;
        let mut stmt_insert_tag = tx
            .prepare_cached(
                "INSERT INTO tags (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando etiqueta demo", err))?;

        for tag in &payload.tags {
            let existing_id: Option<String> = stmt_find_tag
                .query_row(params![tag.name], |r| r.get(0))
                .optional()
                .map_err(|err| AppError::from_sqlite("Error buscando etiqueta demo", err))?;
            let resolved_id = match existing_id {
                Some(id) => id,
                None => {
                    let id = uuid::Uuid::new_v4().to_string();
                    stmt_insert_tag
                        .execute(params![id, tag.name, tag.color, now])
                        .map_err(|err| {
                            AppError::from_sqlite("Error insertando etiqueta demo", err)
                        })?;
                    id
                }
            };
            tag_id_by_key.insert(tag.key.clone(), resolved_id);
        }
    }

    let mut item_id_by_slug: HashMap<String, String> = HashMap::new();
    {
        let mut stmt_insert_item = tx
            .prepare_cached(
                "INSERT INTO items (
                    id, title, author, type, status, file_path, cover_path, file_format,
                    file_size, page_count, current_page, is_favorite, notes, finished_at,
                    last_opened_at, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, 0, ?8, ?9, 0, ?10, ?11, ?12, ?13, ?13)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando libro demo", err))?;
        let mut stmt_link_shelf = tx
            .prepare_cached(
                "INSERT INTO item_shelves (item_id, shelf_id) VALUES (?1, ?2)
                 ON CONFLICT(item_id, shelf_id) DO NOTHING",
            )
            .map_err(|err| AppError::from_sqlite("Error vinculando estantería demo", err))?;
        let mut stmt_link_tag = tx
            .prepare_cached(
                "INSERT INTO item_tags (item_id, tag_id) VALUES (?1, ?2)
                 ON CONFLICT(item_id, tag_id) DO NOTHING",
            )
            .map_err(|err| AppError::from_sqlite("Error vinculando etiqueta demo", err))?;

        for (spec, file_path) in payload.items.iter().zip(item_paths.iter()) {
            let item_id = uuid::Uuid::new_v4().to_string();
            let finished_at = if spec.status == "finished" {
                Some(now.clone())
            } else {
                None
            };
            stmt_insert_item
                .execute(params![
                    item_id,
                    spec.title,
                    spec.author,
                    spec.item_type,
                    spec.status,
                    file_path,
                    spec.file_format,
                    spec.page_count.max(0),
                    spec.current_page.max(0),
                    spec.notes,
                    finished_at,
                    spec.opened_at,
                    now,
                ])
                .map_err(|err| AppError::from_sqlite("Error insertando libro demo", err))?;

            for sk in &spec.shelves {
                if let Some(shelf_id) = shelf_id_by_key.get(sk) {
                    stmt_link_shelf
                        .execute(params![item_id, shelf_id])
                        .map_err(|err| {
                            AppError::from_sqlite("Error asignando estantería demo", err)
                        })?;
                }
            }
            for tk in &spec.tags {
                if let Some(tag_id) = tag_id_by_key.get(tk) {
                    stmt_link_tag
                        .execute(params![item_id, tag_id])
                        .map_err(|err| {
                            AppError::from_sqlite("Error asignando etiqueta demo", err)
                        })?;
                }
            }
            item_id_by_slug.insert(spec.slug.clone(), item_id);
        }
    }

    let mut seeded_highlight_ids: Vec<Option<String>> =
        Vec::with_capacity(payload.highlights.len());
    {
        let mut stmt_insert_hl = tx
            .prepare_cached(
                "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando subrayado demo", err))?;

        for hl in &payload.highlights {
            if let Some(item_id) = item_id_by_slug.get(&hl.item_slug) {
                let hl_id = uuid::Uuid::new_v4().to_string();
                stmt_insert_hl
                    .execute(params![
                        hl_id,
                        item_id,
                        hl.quote_text,
                        hl.note_markdown,
                        hl.page_number,
                        hl.color,
                        now
                    ])
                    .map_err(|err| AppError::from_sqlite("Error insertando subrayado demo", err))?;
                seeded_highlight_ids.push(Some(hl_id));
            } else {
                seeded_highlight_ids.push(None);
            }
        }
    }

    if !payload.flashcards.is_empty() {
        let sample_due_date = match payload.local_date {
            Some(ref d) => d.clone(),
            None => tx
                .query_row("SELECT date('now', 'localtime')", [], |r| {
                    r.get::<_, String>(0)
                })
                .map_err(|err| AppError::from_sqlite("Error resolviendo fecha demo", err))?,
        };
        let mut stmt_insert_fc = tx
            .prepare_cached(
                "INSERT INTO flashcards (
                    id, highlight_id, item_id, card_type, front_markdown, back_markdown,
                    source_quote, page_number, highlight_color, state, due_date,
                    interval_days, ease_factor, repetitions, lapses, is_suspended,
                    last_reviewed_at, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'new', ?10, 0, ?11, 0, 0, 0, NULL, ?12, ?12)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando flashcard demo", err))?;

        for fc in &payload.flashcards {
            if let Some(item_id) = item_id_by_slug.get(&fc.item_slug) {
                let highlight_id = fc
                    .highlight_index
                    .and_then(|idx| seeded_highlight_ids.get(idx))
                    .and_then(|opt| opt.as_ref())
                    .cloned();
                let fc_id = uuid::Uuid::new_v4().to_string();
                stmt_insert_fc
                    .execute(params![
                        fc_id,
                        highlight_id,
                        item_id,
                        fc.card_type,
                        fc.front_markdown,
                        fc.back_markdown,
                        fc.source_quote,
                        fc.page_number,
                        fc.highlight_color,
                        sample_due_date,
                        DEFAULT_EASE_FACTOR,
                        now
                    ])
                    .map_err(|err| AppError::from_sqlite("Error insertando flashcard demo", err))?;
            }
        }
    }

    if !payload.content_sections.is_empty() {
        let mut stmt_insert_sec = tx
            .prepare_cached(
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content)
                 VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando sección demo", err))?;
        let mut stmt_upsert_status = tx
            .prepare_cached(
                "INSERT INTO book_index_status (
                    item_id, status, section_count, word_count, error_message, indexed_at
                 ) VALUES (?1, 'indexed', ?2, ?3, '', ?4)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando estado demo", err))?;

        let mut stats_by_item: HashMap<String, (i64, i64)> = HashMap::new();
        for sec in &payload.content_sections {
            if let Some(item_id) = item_id_by_slug.get(&sec.item_slug) {
                let clean_title = clean_book_content_text(sec.section_title.trim(), 256);
                let clean_body =
                    clean_book_content_text(sec.content.trim(), MAX_BOOK_CONTENT_SECTION_CHARS);
                if clean_body.trim().is_empty() {
                    continue;
                }
                let words = clean_body.split_whitespace().count() as i64;
                stmt_insert_sec
                    .execute(params![item_id, sec.page_number, clean_title, clean_body])
                    .map_err(|err| AppError::from_sqlite("Error insertando sección demo", err))?;
                let entry = stats_by_item.entry(item_id.clone()).or_insert((0, 0));
                entry.0 += 1;
                entry.1 += words;
            }
        }

        for (item_id, (sec_count, word_count)) in stats_by_item {
            stmt_upsert_status
                .execute(params![item_id, sec_count, word_count, now])
                .map_err(|err| AppError::from_sqlite("Error guardando estado demo", err))?;
        }
    }

    Ok(())
}

pub fn clear_sample_library_items(conn: &Connection) -> Result<Vec<String>, AppError> {
    let mut stmt = conn
        .prepare_cached("DELETE FROM items WHERE file_path GLOB 'sample/*' RETURNING id")
        .map_err(|err| AppError::from_sqlite("Error preparando limpieza de ejemplo", err))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|err| AppError::from_sqlite("Error limpiando colección de ejemplo", err))?;
    let mut deleted_ids = Vec::new();
    for row in rows {
        deleted_ids
            .push(row.map_err(|err| AppError::from_sqlite("Error leyendo IDs eliminados", err))?);
    }
    Ok(deleted_ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn clear_sample_library_returns_deleted_sample_ids_only() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('sample-1', 'Demo', 'Autor', 'sample/demo.pdf', 'pdf')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('real-1', 'Real', 'Autor', 'books/real.pdf', 'pdf')",
                [],
            )
            .unwrap();

            let deleted = clear_sample_library_items(conn)?;
            assert_eq!(deleted, vec!["sample-1".to_string()]);
            let remaining: i64 = conn
                .query_row("SELECT COUNT(*) FROM items WHERE id = 'real-1'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(remaining, 1);
            Ok(())
        })
        .unwrap();
    }
}
