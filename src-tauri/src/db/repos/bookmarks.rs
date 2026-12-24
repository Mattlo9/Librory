use crate::db::dto::{Bookmark, BookmarkWithItem, CreateBookmarkInput, UpdateBookmarkInput};
use crate::db::repos::{
    clean_bounded_text, map_bookmark, map_bookmark_with_item, BOOKMARK_COLUMNS,
    BOOKMARK_WITH_ITEM_COLUMNS, MAX_BOOKMARK_NOTE_LEN, MAX_TITLE_LEN,
};
use crate::error::AppError;
use crate::time;
use crate::validation::{clamp_limit, sanitize_fts_query};
use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension};

const MAX_BOOKMARK_CFI_LEN: usize = 8192;

pub fn list_bookmarks_by_item(conn: &Connection, item_id: &str) -> Result<Vec<Bookmark>, AppError> {
    let sql = format!(
        "SELECT {BOOKMARK_COLUMNS}
         FROM bookmarks
         WHERE item_id = ?1
         ORDER BY page_number ASC, created_at ASC"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error listando marcadores del recurso", err))?;
    let rows = stmt
        .query_map(params![item_id], map_bookmark)
        .map_err(|err| AppError::from_sqlite("Error listando marcadores del recurso", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo marcadores del recurso", err))?;
    Ok(rows)
}

pub fn list_bookmarks_with_items(conn: &Connection) -> Result<Vec<BookmarkWithItem>, AppError> {
    let sql = format!(
        "SELECT {BOOKMARK_WITH_ITEM_COLUMNS}
         FROM bookmarks b
         INNER JOIN items i ON i.id = b.item_id
         ORDER BY b.updated_at DESC"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error listando marcadores", err))?;
    let rows = stmt
        .query_map([], map_bookmark_with_item)
        .map_err(|err| AppError::from_sqlite("Error listando marcadores", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo marcadores", err))?;
    Ok(rows)
}

pub fn insert_bookmark(
    conn: &Connection,
    input: CreateBookmarkInput,
) -> Result<Bookmark, AppError> {
    if input.page_number <= 0 {
        return Err(AppError::validation(
            "El número de página o capítulo del marcador debe ser positivo.",
        ));
    }
    let title = clean_bounded_text(input.title.as_deref().unwrap_or("").trim(), MAX_TITLE_LEN);
    let note = clean_bounded_text(
        input.note.as_deref().unwrap_or("").trim(),
        MAX_BOOKMARK_NOTE_LEN,
    );
    let cfi = input
        .location_cfi
        .map(|c| clean_bounded_text(&c, MAX_BOOKMARK_CFI_LEN));
    let id = uuid::Uuid::new_v4().to_string();
    let now = time::utc_now_iso();

    let sql = format!(
        "INSERT INTO bookmarks (
            id, item_id, page_number, location_cfi, title, note, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         RETURNING {BOOKMARK_COLUMNS}"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando marcador", err))?;
    stmt.query_row(
        params![
            id,
            input.item_id,
            input.page_number,
            cfi,
            title,
            note,
            now,
            now
        ],
        map_bookmark,
    )
    .map_err(|err| AppError::from_sqlite("Error guardando marcador", err))
}

pub fn update_bookmark(
    conn: &Connection,
    id: &str,
    patch: UpdateBookmarkInput,
) -> Result<Option<Bookmark>, AppError> {
    let mut assignments = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(title) = patch.title {
        values.push(Value::Text(clean_bounded_text(title.trim(), MAX_TITLE_LEN)));
        assignments.push(format!("title = ?{}", values.len()));
    }
    if let Some(note) = patch.note {
        values.push(Value::Text(clean_bounded_text(
            note.trim(),
            MAX_BOOKMARK_NOTE_LEN,
        )));
        assignments.push(format!("note = ?{}", values.len()));
    }
    if let Some(page) = patch.page_number {
        if page <= 0 {
            return Err(AppError::validation(
                "El número de página o capítulo del marcador debe ser positivo.",
            ));
        }
        values.push(Value::Integer(page));
        assignments.push(format!("page_number = ?{}", values.len()));
    }
    if let Some(cfi_opt) = patch.location_cfi {
        match cfi_opt {
            Some(c) => values.push(Value::Text(clean_bounded_text(&c, MAX_BOOKMARK_CFI_LEN))),
            None => values.push(Value::Null),
        }
        assignments.push(format!("location_cfi = ?{}", values.len()));
    }

    if assignments.is_empty() {
        let sql = format!("SELECT {BOOKMARK_COLUMNS} FROM bookmarks WHERE id = ?1 LIMIT 1");
        let mut stmt = conn
            .prepare_cached(&sql)
            .map_err(|err| AppError::from_sqlite("Error consultando marcador", err))?;
        return stmt
            .query_row(params![id], map_bookmark)
            .optional()
            .map_err(|err| AppError::from_sqlite("Error leyendo marcador", err));
    }

    let now = time::utc_now_iso();
    values.push(Value::Text(now));
    assignments.push(format!("updated_at = ?{}", values.len()));
    values.push(Value::Text(id.to_string()));

    let sql = format!(
        "UPDATE bookmarks SET {} WHERE id = ?{} RETURNING {BOOKMARK_COLUMNS}",
        assignments.join(", "),
        values.len()
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando actualización de marcador", err))?;
    stmt.query_row(params_from_iter(values.iter()), map_bookmark)
        .optional()
        .map_err(|err| AppError::from_sqlite("Error actualizando marcador", err))
}

pub fn delete_bookmark(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.prepare_cached("DELETE FROM bookmarks WHERE id = ?1")
        .map_err(|err| AppError::from_sqlite("Error preparando eliminación de marcador", err))?
        .execute(params![id])
        .map_err(|err| AppError::from_sqlite("Error eliminando marcador", err))?;
    Ok(())
}

pub fn search_bookmarks_fts(
    conn: &Connection,
    query: &str,
    item_id: Option<&str>,
    limit: Option<i64>,
) -> Result<Vec<BookmarkWithItem>, AppError> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }
    let filter_item_id = item_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);
    let safe_limit = clamp_limit(limit, 50, 200);

    let sql = format!(
        "SELECT {BOOKMARK_WITH_ITEM_COLUMNS}
         FROM bookmarks_fts
         INNER JOIN bookmarks b ON b.rowid = bookmarks_fts.rowid
         INNER JOIN items i ON i.id = b.item_id
         WHERE bookmarks_fts MATCH ?1
           AND (?2 IS NULL OR b.item_id = ?2)
         ORDER BY bm25(bookmarks_fts) ASC, b.updated_at DESC
         LIMIT ?3"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando búsqueda de marcadores", err))?;
    let rows = stmt
        .query_map(
            params![match_expr, filter_item_id, safe_limit],
            map_bookmark_with_item,
        )
        .map_err(|err| AppError::from_sqlite("Error buscando marcadores", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo marcadores encontrados", err))?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    fn seed_item(pool: &DbPool, id: &str, title: &str) {
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES (?1, ?2, 'Autor Test', ?3, 'pdf')",
                params![id, title, format!("books/{id}.pdf")],
            )
            .map_err(|e| AppError::from_sqlite("seed item", e))?;
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn bookmarks_crud_validation_fts_and_cascade_work() {
        let pool = DbPool::open_in_memory().unwrap();
        seed_item(&pool, "bm-item-1", "Arquitectura Moderna");
        seed_item(&pool, "bm-item-2", "Compiladores");

        // Invalid page number rejected
        let bad = pool.with_write(|conn| {
            insert_bookmark(
                conn,
                CreateBookmarkInput {
                    item_id: "bm-item-1".to_string(),
                    page_number: 0,
                    location_cfi: None,
                    title: Some("Invalido".to_string()),
                    note: None,
                },
            )
        });
        assert!(bad.is_err());

        // Insert bookmarks out of page order
        let b1 = pool
            .with_write(|conn| {
                insert_bookmark(
                    conn,
                    CreateBookmarkInput {
                        item_id: "bm-item-1".to_string(),
                        page_number: 42,
                        location_cfi: Some("scroll:0.4200".to_string()),
                        title: Some("Capítulo de replicación".to_string()),
                        note: Some("Revisar tabla comparativa".to_string()),
                    },
                )
            })
            .unwrap();
        let b2 = pool
            .with_write(|conn| {
                insert_bookmark(
                    conn,
                    CreateBookmarkInput {
                        item_id: "bm-item-1".to_string(),
                        page_number: 10,
                        location_cfi: None,
                        title: Some("Introducción".to_string()),
                        note: None,
                    },
                )
            })
            .unwrap();
        let _b3 = pool
            .with_write(|conn| {
                insert_bookmark(
                    conn,
                    CreateBookmarkInput {
                        item_id: "bm-item-2".to_string(),
                        page_number: 7,
                        location_cfi: None,
                        title: Some("Análisis léxico".to_string()),
                        note: Some("Autómatas finitos".to_string()),
                    },
                )
            })
            .unwrap();

        // Ordered by page_number ASC
        let by_item = pool
            .with_read(|conn| list_bookmarks_by_item(conn, "bm-item-1"))
            .unwrap();
        assert_eq!(by_item.len(), 2);
        assert_eq!(by_item[0].id, b2.id);
        assert_eq!(by_item[1].id, b1.id);

        // Diacritic-insensitive FTS5 search
        let hits = pool
            .with_read(|conn| search_bookmarks_fts(conn, "replicacion", None, Some(10)))
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].bookmark.id, b1.id);
        assert_eq!(hits[0].item_title, "Arquitectura Moderna");

        // Update bookmark title & note and verify FTS sync
        let updated = pool
            .with_write(|conn| {
                update_bookmark(
                    conn,
                    &b1.id,
                    UpdateBookmarkInput {
                        title: Some("Consenso Raft".to_string()),
                        note: Some("Revisar elección de líder".to_string()),
                        page_number: Some(45),
                        location_cfi: Some(None),
                    },
                )
            })
            .unwrap()
            .expect("bookmark updated");
        assert_eq!(updated.page_number, 45);
        assert_eq!(updated.location_cfi, None);

        let old_hits = pool
            .with_read(|conn| search_bookmarks_fts(conn, "replicacion", None, Some(10)))
            .unwrap();
        assert!(old_hits.is_empty());

        let new_hits = pool
            .with_read(|conn| search_bookmarks_fts(conn, "eleccion lider", None, Some(10)))
            .unwrap();
        assert_eq!(new_hits.len(), 1);
        assert_eq!(new_hits[0].bookmark.id, b1.id);

        // Delete single bookmark
        pool.with_write(|conn| delete_bookmark(conn, &b2.id))
            .unwrap();
        let all_after_del = pool.with_read(list_bookmarks_with_items).unwrap();
        assert_eq!(all_after_del.len(), 2);

        // Filter FTS by item_id
        let filtered_hits = pool
            .with_read(|conn| search_bookmarks_fts(conn, "automatas", Some("bm-item-1"), Some(10)))
            .unwrap();
        assert!(filtered_hits.is_empty());

        let matched_hits = pool
            .with_read(|conn| search_bookmarks_fts(conn, "automatas", Some("bm-item-2"), Some(10)))
            .unwrap();
        assert_eq!(matched_hits.len(), 1);

        // ON DELETE CASCADE cleans bookmarks and bookmarks_fts
        pool.with_write(|conn| {
            conn.execute("DELETE FROM items WHERE id = 'bm-item-1'", [])
                .map_err(|e| AppError::from_sqlite("cascade delete", e))?;
            Ok(())
        })
        .unwrap();

        let remaining = pool.with_read(list_bookmarks_with_items).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].bookmark.item_id, "bm-item-2");

        let raft_after_cascade = pool
            .with_read(|conn| search_bookmarks_fts(conn, "Raft", None, Some(10)))
            .unwrap();
        assert!(raft_after_cascade.is_empty());
    }
}
