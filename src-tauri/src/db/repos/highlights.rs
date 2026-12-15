use crate::db::dto::{CreateHighlightInput, Highlight, HighlightWithItem, UpdateHighlightInput};
use crate::db::repos::{
    clean_bounded_text, map_highlight, map_highlight_with_item, validate_highlight_color,
    HIGHLIGHT_COLUMNS, HIGHLIGHT_WITH_ITEM_COLUMNS, MAX_TEXT_FIELD_LEN,
};
use crate::error::AppError;
use crate::time;
use crate::validation::{clamp_limit, sanitize_fts_query};
use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension};

pub fn list_highlights_with_items(conn: &Connection) -> Result<Vec<HighlightWithItem>, AppError> {
    let sql = format!(
        "SELECT {HIGHLIGHT_WITH_ITEM_COLUMNS}
         FROM highlights h
         INNER JOIN items i ON i.id = h.item_id
         ORDER BY h.created_at DESC"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error listando subrayados", err))?;
    let rows = stmt
        .query_map([], map_highlight_with_item)
        .map_err(|err| AppError::from_sqlite("Error listando subrayados", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo subrayados", err))?;
    Ok(rows)
}

pub fn list_highlights_by_item(
    conn: &Connection,
    item_id: &str,
) -> Result<Vec<Highlight>, AppError> {
    let sql = format!(
        "SELECT {HIGHLIGHT_COLUMNS}
         FROM highlights
         WHERE item_id = ?1
         ORDER BY CASE WHEN page_number IS NULL THEN 1 ELSE 0 END,
                  page_number ASC, created_at ASC"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error listando subrayados del recurso", err))?;
    let rows = stmt
        .query_map(params![item_id], map_highlight)
        .map_err(|err| AppError::from_sqlite("Error listando subrayados del recurso", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo subrayados del recurso", err))?;
    Ok(rows)
}

pub fn insert_highlight(
    conn: &Connection,
    input: CreateHighlightInput,
) -> Result<Highlight, AppError> {
    let quote_text = clean_bounded_text(input.quote_text.trim(), MAX_TEXT_FIELD_LEN);
    if quote_text.is_empty() {
        return Err(AppError::validation(
            "La cita del subrayado no puede estar vacía.",
        ));
    }
    let color = validate_highlight_color(input.color.as_deref().unwrap_or("amber"))?.to_string();
    if let Some(p) = input.page_number {
        if p <= 0 {
            return Err(AppError::validation(
                "El número de página del subrayado debe ser positivo.",
            ));
        }
    }
    let note_md = clean_bounded_text(
        input.note_markdown.as_deref().unwrap_or(""),
        MAX_TEXT_FIELD_LEN,
    );
    let cfi = input.location_cfi.map(|c| clean_bounded_text(&c, 8192));
    let id = uuid::Uuid::new_v4().to_string();
    let now = time::utc_now_iso();

    let sql = format!(
        "INSERT INTO highlights (
            id, item_id, quote_text, note_markdown, page_number, location_cfi, color,
            created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         RETURNING {HIGHLIGHT_COLUMNS}"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando subrayado", err))?;
    stmt.query_row(
        params![
            id,
            input.item_id,
            quote_text,
            note_md,
            input.page_number,
            cfi,
            color,
            now,
            now
        ],
        map_highlight,
    )
    .map_err(|err| AppError::from_sqlite("Error guardando subrayado", err))
}

pub fn update_highlight(
    conn: &Connection,
    id: &str,
    patch: UpdateHighlightInput,
) -> Result<Option<Highlight>, AppError> {
    let mut assignments = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(quote) = patch.quote_text {
        let trimmed = clean_bounded_text(quote.trim(), MAX_TEXT_FIELD_LEN);
        if trimmed.is_empty() {
            return Err(AppError::validation(
                "La cita del subrayado no puede estar vacía.",
            ));
        }
        values.push(Value::Text(trimmed));
        assignments.push(format!("quote_text = ?{}", values.len()));
    }
    if let Some(note_md) = patch.note_markdown {
        values.push(Value::Text(clean_bounded_text(
            &note_md,
            MAX_TEXT_FIELD_LEN,
        )));
        assignments.push(format!("note_markdown = ?{}", values.len()));
    }
    if let Some(page_opt) = patch.page_number {
        match page_opt {
            Some(p) if p > 0 => values.push(Value::Integer(p)),
            Some(_) => {
                return Err(AppError::validation(
                    "El número de página debe ser positivo.",
                ))
            }
            None => values.push(Value::Null),
        }
        assignments.push(format!("page_number = ?{}", values.len()));
    }
    if let Some(cfi_opt) = patch.location_cfi {
        match cfi_opt {
            Some(c) => values.push(Value::Text(clean_bounded_text(&c, 8192))),
            None => values.push(Value::Null),
        }
        assignments.push(format!("location_cfi = ?{}", values.len()));
    }
    if let Some(color) = patch.color {
        validate_highlight_color(&color)?;
        values.push(Value::Text(color));
        assignments.push(format!("color = ?{}", values.len()));
    }

    if assignments.is_empty() {
        let sql = format!("SELECT {HIGHLIGHT_COLUMNS} FROM highlights WHERE id = ?1 LIMIT 1");
        let mut stmt = conn
            .prepare_cached(&sql)
            .map_err(|err| AppError::from_sqlite("Error consultando subrayado", err))?;
        return stmt
            .query_row(params![id], map_highlight)
            .optional()
            .map_err(|err| AppError::from_sqlite("Error leyendo subrayado", err));
    }

    let now = time::utc_now_iso();
    values.push(Value::Text(now));
    assignments.push(format!("updated_at = ?{}", values.len()));
    values.push(Value::Text(id.to_string()));

    let sql = format!(
        "UPDATE highlights SET {} WHERE id = ?{} RETURNING {HIGHLIGHT_COLUMNS}",
        assignments.join(", "),
        values.len()
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando actualización de subrayado", err))?;
    stmt.query_row(params_from_iter(values.iter()), map_highlight)
        .optional()
        .map_err(|err| AppError::from_sqlite("Error actualizando subrayado", err))
}

pub fn search_highlights_fts(
    conn: &Connection,
    query: &str,
    color: Option<&str>,
    item_id: Option<&str>,
    limit: Option<i64>,
) -> Result<Vec<HighlightWithItem>, AppError> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }
    let filter_color = match color
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(c) => Some(validate_highlight_color(c)?.to_string()),
        None => None,
    };
    let filter_item_id = item_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);
    let safe_limit = clamp_limit(limit, 50, 200);

    let sql = format!(
        "SELECT {HIGHLIGHT_WITH_ITEM_COLUMNS}
         FROM highlights_fts
         INNER JOIN highlights h ON h.rowid = highlights_fts.rowid
         INNER JOIN items i ON i.id = h.item_id
         WHERE highlights_fts MATCH ?1
           AND (?2 IS NULL OR h.color = ?2)
           AND (?3 IS NULL OR h.item_id = ?3)
         ORDER BY bm25(highlights_fts) ASC, h.created_at DESC
         LIMIT ?4"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando búsqueda de subrayados", err))?;
    let rows = stmt
        .query_map(
            params![match_expr, filter_color, filter_item_id, safe_limit],
            map_highlight_with_item,
        )
        .map_err(|err| AppError::from_sqlite("Error buscando subrayados", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo subrayados encontrados", err))?;
    Ok(rows)
}

pub fn delete_highlight(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.prepare_cached("DELETE FROM highlights WHERE id = ?1")
        .map_err(|err| AppError::from_sqlite("Error preparando eliminación de subrayado", err))?
        .execute(params![id])
        .map_err(|err| AppError::from_sqlite("Error eliminando subrayado", err))?;
    Ok(())
}
