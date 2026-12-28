use crate::db::dto::{
    CreateNoteInput, NoteBacklink, NoteMetaWithItem, NoteWithItem, UpdateNoteInput,
};
use crate::db::repos::{
    clean_bounded_text, extract_wikilink_targets, map_note_base, map_note_meta_with_item,
    map_note_with_item, normalize_note_tags, MAX_TEXT_FIELD_LEN, MAX_TITLE_LEN, NOTE_COLUMNS,
    NOTE_SNIPPET_SOURCE_CHARS, NOTE_WITH_ITEM_COLUMNS,
};
use crate::error::AppError;
use crate::time;
use crate::validation::{clamp_limit, sanitize_fts_query, sanitize_note_folder};
use rusqlite::{
    params, params_from_iter, types::Value, Connection, OptionalExtension, Transaction,
};

pub fn list_notes_with_items(conn: &Connection) -> Result<Vec<NoteWithItem>, AppError> {
    let sql = format!(
        "SELECT {NOTE_WITH_ITEM_COLUMNS}
         FROM notes n
         LEFT JOIN items i ON i.id = n.item_id
         ORDER BY n.is_pinned DESC, n.updated_at DESC"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error listando notas", err))?;
    let rows = stmt
        .query_map([], map_note_with_item)
        .map_err(|err| AppError::from_sqlite("Error listando notas", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo notas", err))?;
    Ok(rows)
}

pub fn list_notes_meta(conn: &Connection) -> Result<Vec<NoteMetaWithItem>, AppError> {
    let sql = format!(
        "SELECT n.id, n.title, substr(n.content, 1, {NOTE_SNIPPET_SOURCE_CHARS}), n.folder, n.tags_json,
                n.item_id, n.is_pinned, n.created_at, n.updated_at, i.title, i.author
         FROM notes n
         LEFT JOIN items i ON i.id = n.item_id
         ORDER BY n.is_pinned DESC, n.updated_at DESC"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error listando índice de notas", err))?;
    let rows = stmt
        .query_map([], map_note_meta_with_item)
        .map_err(|err| AppError::from_sqlite("Error listando índice de notas", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo índice de notas", err))?;
    Ok(rows)
}

pub fn count_notes_by_item(conn: &Connection, item_id: &str) -> Result<i64, AppError> {
    let mut stmt = conn
        .prepare_cached("SELECT COUNT(*) FROM notes WHERE item_id = ?1")
        .map_err(|err| AppError::from_sqlite("Error contando notas del recurso", err))?;
    stmt.query_row(params![item_id], |r| r.get::<_, i64>(0))
        .map_err(|err| AppError::from_sqlite("Error contando notas del recurso", err))
}

pub fn list_notes_by_item(conn: &Connection, item_id: &str) -> Result<Vec<NoteWithItem>, AppError> {
    let sql = format!(
        "SELECT {NOTE_WITH_ITEM_COLUMNS}
         FROM notes n
         LEFT JOIN items i ON i.id = n.item_id
         WHERE n.item_id = ?1
         ORDER BY n.is_pinned DESC, n.updated_at DESC"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error listando notas del recurso", err))?;
    let rows = stmt
        .query_map(params![item_id], map_note_with_item)
        .map_err(|err| AppError::from_sqlite("Error listando notas del recurso", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo notas del recurso", err))?;
    Ok(rows)
}

pub fn get_note_by_id(conn: &Connection, id: &str) -> Result<Option<NoteWithItem>, AppError> {
    let sql = format!(
        "SELECT {NOTE_WITH_ITEM_COLUMNS}
         FROM notes n
         LEFT JOIN items i ON i.id = n.item_id
         WHERE n.id = ?1
         LIMIT 1"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error consultando nota", err))?;
    stmt.query_row(params![id], map_note_with_item)
        .optional()
        .map_err(|err| AppError::from_sqlite("Error leyendo nota", err))
}

fn sync_note_links(
    tx: &Transaction<'_>,
    source_id: &str,
    content: &str,
    is_new: bool,
) -> Result<(), AppError> {
    if !is_new {
        tx.prepare_cached("DELETE FROM note_links WHERE source_id = ?1")
            .map_err(|err| AppError::from_sqlite("Error limpiando enlaces de nota", err))?
            .execute(params![source_id])
            .map_err(|err| AppError::from_sqlite("Error limpiando enlaces de nota", err))?;
    }

    let targets = extract_wikilink_targets(content);
    if !targets.is_empty() {
        let mut stmt = tx
            .prepare_cached(
                "INSERT OR IGNORE INTO note_links (source_id, target_title_norm)
                 VALUES (?1, ?2)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando enlaces de nota", err))?;
        for target in targets {
            stmt.execute(params![source_id, target])
                .map_err(|err| AppError::from_sqlite("Error guardando enlace de nota", err))?;
        }
    }
    Ok(())
}

pub fn list_note_backlinks(
    conn: &Connection,
    exclude_id: &str,
    title: &str,
) -> Result<Vec<NoteBacklink>, AppError> {
    let normalized_title = title.trim().to_lowercase();
    if normalized_title.is_empty() {
        return Ok(Vec::new());
    }

    let mut stmt = conn
        .prepare_cached(
            "SELECT n.id, n.title
             FROM note_links nl
             INNER JOIN notes n ON n.id = nl.source_id
             WHERE nl.target_title_norm = ?1 AND n.id != ?2
             ORDER BY n.is_pinned DESC, n.updated_at DESC",
        )
        .map_err(|err| AppError::from_sqlite("Error buscando retroenlaces de notas", err))?;
    let rows = stmt
        .query_map(params![normalized_title, exclude_id], |r| {
            Ok(NoteBacklink {
                id: r.get(0)?,
                title: r.get(1)?,
            })
        })
        .map_err(|err| AppError::from_sqlite("Error consultando retroenlaces de notas", err))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo retroenlace de nota", err))
}

pub fn search_notes_fts(
    conn: &Connection,
    query: &str,
    folder: Option<&str>,
    item_id: Option<&str>,
    unlinked_only: bool,
    limit: Option<i64>,
) -> Result<Vec<NoteMetaWithItem>, AppError> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }
    let filter_folder = match folder.map(str::trim) {
        None | Some("all") => None,
        Some("__root__") | Some("") => Some(String::new()),
        Some(f) => Some(f.to_string()),
    };
    let trimmed_item_id = item_id.map(str::trim);
    let effective_unlinked = unlinked_only || trimmed_item_id == Some("__none__");
    let unlinked_flag: i64 = if effective_unlinked { 1 } else { 0 };
    let filter_item_id = if effective_unlinked {
        None
    } else {
        trimmed_item_id
            .filter(|s| !s.is_empty() && *s != "all")
            .map(str::to_string)
    };
    let safe_limit = clamp_limit(limit, 50, 200);

    let sql = format!(
        "SELECT n.id, n.title, substr(n.content, 1, {NOTE_SNIPPET_SOURCE_CHARS}), n.folder, n.tags_json,
                n.item_id, n.is_pinned, n.created_at, n.updated_at, i.title, i.author
         FROM notes_fts
         INNER JOIN notes n ON n.rowid = notes_fts.rowid
         LEFT JOIN items i ON i.id = n.item_id
         WHERE notes_fts MATCH ?1
           AND (?2 IS NULL OR LOWER(TRIM(n.folder)) = LOWER(?2))
           AND (?3 = 0 OR n.item_id IS NULL)
           AND (?4 IS NULL OR n.item_id = ?4)
         ORDER BY n.is_pinned DESC, bm25(notes_fts) ASC, n.updated_at DESC
         LIMIT ?5"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando búsqueda de notas", err))?;
    let rows = stmt
        .query_map(
            params![
                match_expr,
                filter_folder,
                unlinked_flag,
                filter_item_id,
                safe_limit
            ],
            map_note_meta_with_item,
        )
        .map_err(|err| AppError::from_sqlite("Error ejecutando búsqueda de notas", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo resultados de notas", err))?;
    Ok(rows)
}

pub struct PreparedNoteInsert {
    pub id: String,
    pub title: String,
    pub content: String,
    pub folder: String,
    pub tags_json: String,
    pub item_id: Option<String>,
    pub is_pinned: i64,
    pub now: String,
}

pub fn prepare_note_insert(input: CreateNoteInput) -> PreparedNoteInsert {
    let trimmed_title = clean_bounded_text(input.title.trim(), MAX_TITLE_LEN);
    let title = if trimmed_title.is_empty() {
        "Nota sin título".to_string()
    } else {
        trimmed_title
    };
    let content = clean_bounded_text(input.content.as_deref().unwrap_or(""), MAX_TEXT_FIELD_LEN);
    let folder = sanitize_note_folder(input.folder.as_deref().unwrap_or(""));
    let tags = normalize_note_tags(input.tags.as_deref().unwrap_or(&[]));
    let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());
    let is_pinned: i64 = if input.is_pinned.unwrap_or(false) {
        1
    } else {
        0
    };
    PreparedNoteInsert {
        id: uuid::Uuid::new_v4().to_string(),
        title,
        content,
        folder,
        tags_json,
        item_id: input.item_id,
        is_pinned,
        now: time::utc_now_iso(),
    }
}

fn attach_note_item_meta(conn: &Connection, note: &mut NoteWithItem) -> Result<(), AppError> {
    if let Some(ref item_id) = note.item_id {
        let mut stmt = conn
            .prepare_cached("SELECT title, author FROM items WHERE id = ?1 LIMIT 1")
            .map_err(|err| AppError::from_sqlite("Error preparando metadatos del recurso", err))?;
        if let Some((title, author)) = stmt
            .query_row(params![item_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .optional()
            .map_err(|err| AppError::from_sqlite("Error leyendo metadatos del recurso", err))?
        {
            note.item_title = Some(title);
            note.item_author = Some(author);
        }
    }
    Ok(())
}

pub fn insert_prepared_note(
    tx: &Transaction<'_>,
    prepared: PreparedNoteInsert,
) -> Result<NoteWithItem, AppError> {
    let sql = format!(
        "INSERT INTO notes (id, title, content, folder, tags_json, item_id, is_pinned, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         RETURNING {NOTE_COLUMNS}"
    );
    let mut note = {
        let mut stmt = tx
            .prepare_cached(&sql)
            .map_err(|err| AppError::from_sqlite("Error preparando creación de nota", err))?;
        stmt.query_row(
            params![
                prepared.id,
                prepared.title,
                prepared.content,
                prepared.folder,
                prepared.tags_json,
                prepared.item_id,
                prepared.is_pinned,
                prepared.now,
                prepared.now
            ],
            map_note_base,
        )
        .map_err(|err| AppError::from_sqlite("Error creando nota", err))?
    };
    sync_note_links(tx, &note.id, &note.content, true)?;
    attach_note_item_meta(tx, &mut note)?;
    Ok(note)
}

pub fn update_note(
    tx: &Transaction<'_>,
    id: &str,
    patch: UpdateNoteInput,
) -> Result<Option<NoteWithItem>, AppError> {
    let mut assignments = Vec::new();
    let mut values: Vec<Value> = Vec::new();
    let content_changed = patch.content.is_some();

    if let Some(title) = patch.title {
        let trimmed = clean_bounded_text(title.trim(), MAX_TITLE_LEN);
        let resolved = if trimmed.is_empty() {
            "Nota sin título".to_string()
        } else {
            trimmed
        };
        values.push(Value::Text(resolved));
        assignments.push(format!("title = ?{}", values.len()));
    }
    if let Some(content) = patch.content {
        values.push(Value::Text(clean_bounded_text(
            &content,
            MAX_TEXT_FIELD_LEN,
        )));
        assignments.push(format!("content = ?{}", values.len()));
    }
    if let Some(folder) = patch.folder {
        values.push(Value::Text(sanitize_note_folder(&folder)));
        assignments.push(format!("folder = ?{}", values.len()));
    }
    if let Some(tags) = patch.tags {
        let normalized = normalize_note_tags(&tags);
        let json = serde_json::to_string(&normalized).unwrap_or_else(|_| "[]".to_string());
        values.push(Value::Text(json));
        assignments.push(format!("tags_json = ?{}", values.len()));
    }
    if let Some(item_opt) = patch.item_id {
        match item_opt {
            Some(iid) => values.push(Value::Text(iid)),
            None => values.push(Value::Null),
        }
        assignments.push(format!("item_id = ?{}", values.len()));
    }
    if let Some(is_pinned) = patch.is_pinned {
        values.push(Value::Integer(if is_pinned { 1 } else { 0 }));
        assignments.push(format!("is_pinned = ?{}", values.len()));
    }

    if assignments.is_empty() {
        return get_note_by_id(tx, id);
    }

    let now = time::utc_now_iso();
    values.push(Value::Text(now));
    assignments.push(format!("updated_at = ?{}", values.len()));
    values.push(Value::Text(id.to_string()));

    let sql = format!(
        "UPDATE notes SET {} WHERE id = ?{} RETURNING {NOTE_COLUMNS}",
        assignments.join(", "),
        values.len()
    );
    let updated = {
        let mut stmt = tx
            .prepare(&sql)
            .map_err(|err| AppError::from_sqlite("Error preparando actualización de nota", err))?;
        stmt.query_row(params_from_iter(values.iter()), map_note_base)
            .optional()
            .map_err(|err| AppError::from_sqlite("Error actualizando nota", err))?
    };

    if let Some(mut note) = updated {
        if content_changed {
            sync_note_links(tx, &note.id, &note.content, false)?;
        }
        attach_note_item_meta(tx, &mut note)?;
        Ok(Some(note))
    } else {
        Ok(None)
    }
}

pub fn delete_note(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.prepare_cached("DELETE FROM notes WHERE id = ?1")
        .map_err(|err| AppError::from_sqlite("Error preparando eliminación de nota", err))?
        .execute(params![id])
        .map_err(|err| AppError::from_sqlite("Error eliminando nota", err))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn lists_lightweight_meta_and_computes_wikilink_backlinks() {
        let pool = DbPool::open_in_memory().unwrap();
        let (target_id, source_id) = pool
            .with_write_tx(|tx| {
                let target = insert_prepared_note(
                    tx,
                    prepare_note_insert(CreateNoteInput {
                        title: "Arquitectura Local".to_string(),
                        content: Some("# Arquitectura Local\nCuerpo extenso...".to_string()),
                        folder: Some("Sistema".to_string()),
                        tags: Some(vec!["#rust".to_string()]),
                        item_id: None,
                        is_pinned: Some(true),
                    }),
                )?;
                let source = insert_prepared_note(
                    tx,
                    prepare_note_insert(CreateNoteInput {
                        title: "Nota Puente".to_string(),
                        content: Some(
                            "Referencia a [[arquitectura local|la arq]] aquí.".to_string(),
                        ),
                        folder: None,
                        tags: None,
                        item_id: None,
                        is_pinned: Some(false),
                    }),
                )?;
                let _self_link = insert_prepared_note(
                    tx,
                    prepare_note_insert(CreateNoteInput {
                        title: "Sin enlace".to_string(),
                        content: Some("[[Otra cosa]]".to_string()),
                        folder: None,
                        tags: None,
                        item_id: None,
                        is_pinned: Some(false),
                    }),
                )?;
                Ok((target.id, source.id))
            })
            .unwrap();

        pool.with_read(|conn| {
            let meta = list_notes_meta(conn).unwrap();
            assert_eq!(meta.len(), 3);
            assert!(meta[0].is_pinned == 1);
            assert!(meta[0].snippet.contains("Arquitectura Local"));

            let backlinks = list_note_backlinks(conn, &target_id, "  Arquitectura Local ").unwrap();
            assert_eq!(backlinks.len(), 1);
            assert_eq!(backlinks[0].id, source_id);
            Ok(())
        })
        .unwrap();

        // Verify note_links sync on update and CASCADE cleanup on delete
        let second_target_id = pool
            .with_write_tx(|tx| {
                let n2 = insert_prepared_note(
                    tx,
                    prepare_note_insert(CreateNoteInput {
                        title: "Diseño".to_string(),
                        content: Some("Otro tema".to_string()),
                        folder: None,
                        tags: None,
                        item_id: None,
                        is_pinned: Some(false),
                    }),
                )?;
                update_note(
                    tx,
                    &source_id,
                    UpdateNoteInput {
                        content: Some("Ahora enlaza a [[DISEÑO]] y ya no al anterior.".to_string()),
                        ..Default::default()
                    },
                )?;
                Ok(n2.id)
            })
            .unwrap();

        pool.with_read(|conn| {
            let old_backlinks = list_note_backlinks(conn, &target_id, "Arquitectura Local")?;
            assert!(old_backlinks.is_empty());
            let new_backlinks = list_note_backlinks(conn, &second_target_id, "Diseño")?;
            assert_eq!(new_backlinks.len(), 1);
            assert_eq!(new_backlinks[0].id, source_id);

            // Confirm query plan uses idx_note_links_target
            let mut plan_stmt = conn
                .prepare(
                    "EXPLAIN QUERY PLAN
                 SELECT n.id, n.title
                 FROM note_links nl
                 INNER JOIN notes n ON n.id = nl.source_id
                 WHERE nl.target_title_norm = 'diseño' AND n.id != 'x'
                 ORDER BY n.is_pinned DESC, n.updated_at DESC",
                )
                .unwrap();
            let details: Vec<String> = plan_stmt
                .query_map([], |r| r.get::<_, String>(3))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            assert!(
                details.iter().any(|d| d.contains("idx_note_links_target")),
                "expected idx_note_links_target in query plan, got: {details:?}"
            );
            Ok(())
        })
        .unwrap();

        pool.with_write(|conn| delete_note(conn, &source_id))
            .unwrap();
        pool.with_read(|conn| {
            let remaining: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM note_links WHERE source_id = ?1",
                    params![source_id],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(remaining, 0);
            assert!(list_note_backlinks(conn, &second_target_id, "Diseño")?.is_empty());
            Ok(())
        })
        .unwrap();
    }
}
