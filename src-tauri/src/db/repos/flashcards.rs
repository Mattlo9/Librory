use crate::db::dto::{
    BulkCreateFlashcardsInput, CreateFlashcardInput, Flashcard, FlashcardStatsSummary,
    FlashcardWithItem, ReviewFlashcardInput, ReviewFlashcardResult, UpdateFlashcardInput,
};
use crate::db::repos::{
    clean_bounded_text, dedup_bulk_ids, map_flashcard_with_item, validate_flashcard_type,
    validate_highlight_color, FLASHCARD_WITH_ITEM_COLUMNS, MAX_TEXT_FIELD_LEN,
};
use crate::error::AppError;
use crate::srs::{
    clamp_ease, compute_review_streak, compute_sm2_review_for_card, preview_rating_days_fast,
    SrsCardState, DEFAULT_EASE_FACTOR,
};
use crate::time;
use crate::validation::{clamp_limit, sanitize_fts_query, validate_iso_date_key};
use rusqlite::{
    params, params_from_iter, types::Value, Connection, OptionalExtension, Transaction,
};
use std::collections::HashMap;

fn resolve_today_local(conn: &Connection, candidate: Option<&str>) -> Result<String, AppError> {
    if let Some(d) = candidate {
        validate_iso_date_key(d).map_err(AppError::validation)?;
        return Ok(d.to_string());
    }
    conn.query_row("SELECT date('now', 'localtime')", [], |r| {
        r.get::<_, String>(0)
    })
    .map_err(|err| AppError::from_sqlite("Error resolviendo fecha local", err))
}

pub fn get_flashcard_with_item_sync(
    conn: &Connection,
    id: &str,
    today_local_date: &str,
) -> Result<Option<FlashcardWithItem>, AppError> {
    let today_days = time::parse_iso_date_to_days(today_local_date).unwrap_or(0);
    let sql = format!(
        "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
         FROM flashcards f
         LEFT JOIN items i ON i.id = f.item_id
         WHERE f.id = ?1
         LIMIT 1"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error consultando flashcard", err))?;
    stmt.query_row(params![id], |r| {
        map_flashcard_with_item(r, today_local_date, today_days)
    })
    .optional()
    .map_err(|err| AppError::from_sqlite("Error leyendo flashcard", err))
}

pub fn list_flashcards_with_items(conn: &Connection) -> Result<Vec<FlashcardWithItem>, AppError> {
    let today_local = resolve_today_local(conn, None)?;
    let today_days = time::parse_iso_date_to_days(&today_local).unwrap_or(0);
    let sql = format!(
        "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
         FROM flashcards f
         LEFT JOIN items i ON i.id = f.item_id
         ORDER BY f.is_suspended ASC, f.due_date ASC, f.updated_at DESC"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando lista de flashcards", err))?;
    let rows = stmt
        .query_map([], |r| map_flashcard_with_item(r, &today_local, today_days))
        .map_err(|err| AppError::from_sqlite("Error listando flashcards", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo flashcards", err))?;
    Ok(rows)
}

pub fn list_due_flashcards(
    conn: &Connection,
    local_date: &str,
    item_id: Option<&str>,
    limit: Option<i64>,
) -> Result<Vec<FlashcardWithItem>, AppError> {
    validate_iso_date_key(local_date).map_err(AppError::validation)?;
    let today_days = time::parse_iso_date_to_days(local_date).unwrap_or(0);
    let safe_limit = clamp_limit(limit, 200, 1000);
    let order_clause = "ORDER BY f.due_date ASC, \
        CASE f.state \
            WHEN 'relearning' THEN 0 \
            WHEN 'learning' THEN 1 \
            WHEN 'review' THEN 2 \
            ELSE 3 \
        END ASC, \
        f.created_at ASC";

    if let Some(iid) = item_id {
        let sql = format!(
            "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
             FROM flashcards f
             LEFT JOIN items i ON i.id = f.item_id
             WHERE f.is_suspended = 0 AND f.due_date <= ?1 AND f.item_id = ?2
             {order_clause}
             LIMIT ?3"
        );
        let mut stmt = conn
            .prepare_cached(&sql)
            .map_err(|err| AppError::from_sqlite("Error preparando cola de repaso", err))?;
        let rows = stmt
            .query_map(params![local_date, iid, safe_limit], |r| {
                map_flashcard_with_item(r, local_date, today_days)
            })
            .map_err(|err| AppError::from_sqlite("Error listando cola de repaso", err))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo cola de repaso", err))?;
        Ok(rows)
    } else {
        let sql = format!(
            "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
             FROM flashcards f
             LEFT JOIN items i ON i.id = f.item_id
             WHERE f.is_suspended = 0 AND f.due_date <= ?1
             {order_clause}
             LIMIT ?2"
        );
        let mut stmt = conn
            .prepare_cached(&sql)
            .map_err(|err| AppError::from_sqlite("Error preparando cola de repaso", err))?;
        let rows = stmt
            .query_map(params![local_date, safe_limit], |r| {
                map_flashcard_with_item(r, local_date, today_days)
            })
            .map_err(|err| AppError::from_sqlite("Error listando cola de repaso", err))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo cola de repaso", err))?;
        Ok(rows)
    }
}

pub fn list_flashcard_highlight_ids(conn: &Connection) -> Result<Vec<String>, AppError> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT DISTINCT highlight_id FROM flashcards WHERE highlight_id IS NOT NULL",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando IDs de subrayados", err))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|err| AppError::from_sqlite("Error listando IDs de subrayados", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo IDs de subrayados", err))?;
    Ok(rows)
}

#[derive(Default)]
pub struct FlashcardFtsFilters<'a> {
    pub item_id: Option<&'a str>,
    pub card_type: Option<&'a str>,
    pub status: Option<&'a str>,
    pub local_date: Option<&'a str>,
}

pub fn search_flashcards_fts(
    conn: &Connection,
    query: &str,
    filters: FlashcardFtsFilters<'_>,
    limit: Option<i64>,
) -> Result<Vec<FlashcardWithItem>, AppError> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }
    let filter_item_id = filters
        .item_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);
    let filter_card_type = match filters
        .card_type
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(ct) => Some(validate_flashcard_type(ct)?.to_string()),
        None => None,
    };
    let filter_status = match filters
        .status
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(st @ ("due" | "new" | "learning" | "mature" | "suspended")) => Some(st.to_string()),
        Some(_) => {
            return Err(AppError::validation(
                "Estado de flashcard inválido para búsqueda.",
            ))
        }
        None => None,
    };
    let resolved_local_date = match filter_status.as_deref() {
        Some("due") => {
            let date_str = filters
                .local_date
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::validation("Fecha local requerida para filtrar tarjetas pendientes.")
                })?;
            validate_iso_date_key(date_str).map_err(AppError::validation)?;
            Some(date_str.to_string())
        }
        _ => None,
    };
    let preview_today = match resolved_local_date.as_deref() {
        Some(d) => d.to_string(),
        None => resolve_today_local(
            conn,
            filters.local_date.map(str::trim).filter(|s| !s.is_empty()),
        )?,
    };
    let preview_today_days = time::parse_iso_date_to_days(&preview_today).unwrap_or(0);
    let safe_limit = clamp_limit(limit, 50, 200);

    let sql = format!(
        "SELECT {FLASHCARD_WITH_ITEM_COLUMNS}
         FROM flashcards_fts
         INNER JOIN flashcards f ON f.rowid = flashcards_fts.rowid
         LEFT JOIN items i ON i.id = f.item_id
         WHERE flashcards_fts MATCH ?1
           AND (?2 IS NULL OR f.item_id = ?2)
           AND (?3 IS NULL OR f.card_type = ?3)
           AND (
             ?4 IS NULL
             OR (?4 = 'suspended' AND f.is_suspended = 1)
             OR (?4 = 'due' AND f.is_suspended = 0 AND f.due_date <= ?5)
             OR (?4 = 'new' AND f.is_suspended = 0 AND f.state = 'new')
             OR (?4 = 'learning' AND f.is_suspended = 0 AND (f.state = 'learning' OR f.state = 'relearning'))
             OR (?4 = 'mature' AND f.is_suspended = 0 AND f.state = 'review' AND f.interval_days >= 21)
           )
         ORDER BY bm25(flashcards_fts) ASC, f.updated_at DESC
         LIMIT ?6"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando búsqueda de flashcards", err))?;
    let rows = stmt
        .query_map(
            params![
                match_expr,
                filter_item_id,
                filter_card_type,
                filter_status,
                resolved_local_date,
                safe_limit
            ],
            |r| map_flashcard_with_item(r, &preview_today, preview_today_days),
        )
        .map_err(|err| AppError::from_sqlite("Error buscando flashcards", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo flashcards encontradas", err))?;
    Ok(rows)
}

pub fn create_flashcard(
    tx: &Transaction<'_>,
    input: CreateFlashcardInput,
) -> Result<FlashcardWithItem, AppError> {
    let front = clean_bounded_text(input.front_markdown.trim(), MAX_TEXT_FIELD_LEN);
    if front.is_empty() {
        return Err(AppError::validation(
            "El anverso de la flashcard no puede estar vacío.",
        ));
    }
    let card_type =
        validate_flashcard_type(input.card_type.as_deref().unwrap_or("qa"))?.to_string();
    let back = clean_bounded_text(
        input.back_markdown.as_deref().unwrap_or("").trim(),
        MAX_TEXT_FIELD_LEN,
    );
    let source_quote = clean_bounded_text(
        input.source_quote.as_deref().unwrap_or("").trim(),
        MAX_TEXT_FIELD_LEN,
    );
    if let Some(p) = input.page_number {
        if p <= 0 {
            return Err(AppError::validation(
                "El número de página de la flashcard debe ser positivo.",
            ));
        }
    }
    let highlight_color = match input.highlight_color {
        Some(c) => Some(validate_highlight_color(&c)?.to_string()),
        None => None,
    };
    let resolved_due_date = resolve_today_local(tx, input.due_date.as_deref())?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = time::utc_now_iso();

    tx.prepare_cached(
        "INSERT INTO flashcards (
            id, highlight_id, item_id, card_type, front_markdown, back_markdown,
            source_quote, page_number, highlight_color, state, due_date,
            interval_days, ease_factor, repetitions, lapses, is_suspended,
            last_reviewed_at, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'new', ?10, 0, ?11, 0, 0, 0, NULL, ?12, ?12)",
    )
    .map_err(|err| AppError::from_sqlite("Error preparando creación de flashcard", err))?
    .execute(params![
        id,
        input.highlight_id,
        input.item_id,
        card_type,
        front,
        back,
        source_quote,
        input.page_number,
        highlight_color,
        resolved_due_date,
        DEFAULT_EASE_FACTOR,
        now
    ])
    .map_err(|err| AppError::from_sqlite("Error guardando flashcard", err))?;

    get_flashcard_with_item_sync(tx, &id, &resolved_due_date)?
        .ok_or_else(|| AppError::not_found("No se pudo leer la flashcard recién creada."))
}

fn build_bulk_card_content(
    card_type: &str,
    quote_text: &str,
    note_markdown: &str,
    item_title: &str,
    page_number: Option<i64>,
) -> (String, String) {
    let trimmed_quote = quote_text.trim();
    let trimmed_note = note_markdown.trim();
    if card_type == "recall" {
        (trimmed_quote.to_string(), trimmed_note.to_string())
    } else if !trimmed_note.is_empty() {
        (trimmed_note.to_string(), trimmed_quote.to_string())
    } else {
        let loc = match page_number {
            Some(p) if p > 0 => format!(" (pág. {p})"),
            _ => String::new(),
        };
        let prompt = format!("Idea clave de «{item_title}»{loc}");
        (prompt, trimmed_quote.to_string())
    }
}

struct HighlightBulkRow {
    id: String,
    item_id: String,
    quote_text: String,
    note_markdown: String,
    page_number: Option<i64>,
    color: String,
    item_title: String,
    item_author: String,
    item_file_format: String,
    item_file_path: String,
}

/// Replaces 4N queries with a 2-query batch transaction (1 batch SELECT + 1 prepared INSERT loop)
/// constructing `FlashcardWithItem` responses directly in memory without read-back queries.
pub fn bulk_create_flashcards_from_highlights(
    tx: &Transaction<'_>,
    input: BulkCreateFlashcardsInput,
) -> Result<Vec<FlashcardWithItem>, AppError> {
    let unique_ids = dedup_bulk_ids(input.highlight_ids)?;
    if unique_ids.is_empty() {
        return Ok(Vec::new());
    }
    let due_date = input.due_date;
    validate_iso_date_key(&due_date).map_err(AppError::validation)?;
    let card_type =
        validate_flashcard_type(input.card_type.as_deref().unwrap_or("recall"))?.to_string();
    let skip_existing = input.skip_existing.unwrap_or(true);
    let ids_json = serde_json::to_string(&unique_ids)
        .map_err(|_| AppError::internal("Error serializando subrayados."))?;

    // Query 1: fetch all eligible highlights + book metadata in one batch query.
    let mut by_highlight_id: HashMap<String, HighlightBulkRow> =
        HashMap::with_capacity(unique_ids.len());
    {
        let mut stmt_hl = tx
            .prepare_cached(
                "SELECT h.id, h.item_id, h.quote_text, h.note_markdown, h.page_number, h.color,
                        i.title, i.author, i.file_format, i.file_path
                 FROM highlights h
                 INNER JOIN items i ON i.id = h.item_id
                 WHERE h.id IN (SELECT value FROM json_each(?1))
                   AND (?2 = 0 OR NOT EXISTS (SELECT 1 FROM flashcards f WHERE f.highlight_id = h.id))",
            )
            .map_err(|err| AppError::from_sqlite("Error cargando subrayados para lote", err))?;
        let skip_flag: i64 = if skip_existing { 1 } else { 0 };
        let rows = stmt_hl
            .query_map(params![ids_json, skip_flag], |r| {
                Ok(HighlightBulkRow {
                    id: r.get(0)?,
                    item_id: r.get(1)?,
                    quote_text: r.get(2)?,
                    note_markdown: r.get(3)?,
                    page_number: r.get(4)?,
                    color: r.get(5)?,
                    item_title: r.get(6)?,
                    item_author: r.get(7)?,
                    item_file_format: r.get(8)?,
                    item_file_path: r.get(9)?,
                })
            })
            .map_err(|err| AppError::from_sqlite("Error consultando subrayados", err))?;
        for row in rows {
            let hl = row.map_err(|err| AppError::from_sqlite("Error leyendo subrayado", err))?;
            by_highlight_id.insert(hl.id.clone(), hl);
        }
    }

    if by_highlight_id.is_empty() {
        return Ok(Vec::new());
    }

    // Query 2: single prepared INSERT loop + in-memory DTO construction.
    let now = time::utc_now_iso();
    let due_date_days = time::parse_iso_date_to_days(&due_date).unwrap_or(0);
    let mut created_cards = Vec::with_capacity(by_highlight_id.len());
    {
        let mut stmt_insert = tx
            .prepare_cached(
                "INSERT INTO flashcards (
                    id, highlight_id, item_id, card_type, front_markdown, back_markdown,
                    source_quote, page_number, highlight_color, state, due_date,
                    interval_days, ease_factor, repetitions, lapses, is_suspended,
                    last_reviewed_at, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'new', ?10, 0, ?11, 0, 0, 0, NULL, ?12, ?12)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando inserción en lote", err))?;

        for hl_id in unique_ids {
            let Some(hl) = by_highlight_id.remove(&hl_id) else {
                continue;
            };
            let (raw_front, raw_back) = build_bulk_card_content(
                &card_type,
                &hl.quote_text,
                &hl.note_markdown,
                &hl.item_title,
                hl.page_number,
            );
            let front = clean_bounded_text(raw_front.trim(), MAX_TEXT_FIELD_LEN);
            if front.is_empty() {
                continue;
            }
            let back = clean_bounded_text(raw_back.trim(), MAX_TEXT_FIELD_LEN);
            let source_quote = clean_bounded_text(hl.quote_text.trim(), MAX_TEXT_FIELD_LEN);
            let card_id = uuid::Uuid::new_v4().to_string();

            stmt_insert
                .execute(params![
                    card_id,
                    hl.id,
                    hl.item_id,
                    card_type,
                    front,
                    back,
                    source_quote,
                    hl.page_number,
                    hl.color,
                    due_date,
                    DEFAULT_EASE_FACTOR,
                    now
                ])
                .map_err(|err| AppError::from_sqlite("Error insertando flashcard en lote", err))?;

            let preview = preview_rating_days_fast(
                "new",
                0,
                0,
                DEFAULT_EASE_FACTOR,
                0,
                Some(due_date.as_str()),
                &due_date,
                due_date_days,
                &card_id,
            );

            created_cards.push(FlashcardWithItem {
                card: Flashcard {
                    id: card_id,
                    highlight_id: Some(hl.id),
                    item_id: Some(hl.item_id),
                    card_type: card_type.clone(),
                    front_markdown: front,
                    back_markdown: back,
                    source_quote,
                    page_number: hl.page_number,
                    highlight_color: Some(hl.color),
                    state: "new".to_string(),
                    due_date: due_date.clone(),
                    interval_days: 0,
                    ease_factor: DEFAULT_EASE_FACTOR,
                    repetitions: 0,
                    lapses: 0,
                    is_suspended: 0,
                    last_reviewed_at: None,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                },
                item_title: Some(hl.item_title),
                item_author: Some(hl.item_author),
                item_file_format: Some(hl.item_file_format),
                item_file_path: Some(hl.item_file_path),
                rating_preview_days: preview,
            });
        }
    }

    Ok(created_cards)
}

pub struct PreparedFlashcardUpdate {
    pub assignments: Vec<String>,
    pub values: Vec<Value>,
}

pub fn prepare_flashcard_update(
    patch: UpdateFlashcardInput,
) -> Result<PreparedFlashcardUpdate, AppError> {
    let mut assignments = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(card_type) = patch.card_type {
        validate_flashcard_type(&card_type)?;
        values.push(Value::Text(card_type));
        assignments.push(format!("card_type = ?{}", values.len()));
    }
    if let Some(front) = patch.front_markdown {
        let trimmed = clean_bounded_text(front.trim(), MAX_TEXT_FIELD_LEN);
        if trimmed.is_empty() {
            return Err(AppError::validation(
                "El anverso de la flashcard no puede estar vacío.",
            ));
        }
        values.push(Value::Text(trimmed));
        assignments.push(format!("front_markdown = ?{}", values.len()));
    }
    if let Some(back) = patch.back_markdown {
        values.push(Value::Text(clean_bounded_text(
            back.trim(),
            MAX_TEXT_FIELD_LEN,
        )));
        assignments.push(format!("back_markdown = ?{}", values.len()));
    }
    if let Some(quote) = patch.source_quote {
        values.push(Value::Text(clean_bounded_text(
            quote.trim(),
            MAX_TEXT_FIELD_LEN,
        )));
        assignments.push(format!("source_quote = ?{}", values.len()));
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
    if let Some(color_opt) = patch.highlight_color {
        match color_opt {
            Some(c) => {
                validate_highlight_color(&c)?;
                values.push(Value::Text(c));
            }
            None => values.push(Value::Null),
        }
        assignments.push(format!("highlight_color = ?{}", values.len()));
    }
    if let Some(is_suspended) = patch.is_suspended {
        values.push(Value::Integer(if is_suspended { 1 } else { 0 }));
        assignments.push(format!("is_suspended = ?{}", values.len()));
    }

    Ok(PreparedFlashcardUpdate {
        assignments,
        values,
    })
}

pub fn apply_flashcard_update(
    tx: &Transaction<'_>,
    id: &str,
    mut prepared: PreparedFlashcardUpdate,
) -> Result<Option<FlashcardWithItem>, AppError> {
    let today_local = resolve_today_local(tx, None)?;
    if prepared.assignments.is_empty() {
        return get_flashcard_with_item_sync(tx, id, &today_local);
    }

    let now = time::utc_now_iso();
    prepared.values.push(Value::Text(now));
    prepared
        .assignments
        .push(format!("updated_at = ?{}", prepared.values.len()));
    prepared.values.push(Value::Text(id.to_string()));

    let sql = format!(
        "UPDATE flashcards SET {} WHERE id = ?{}",
        prepared.assignments.join(", "),
        prepared.values.len()
    );
    let changed = tx
        .prepare(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando actualización de flashcard", err))?
        .execute(params_from_iter(prepared.values.iter()))
        .map_err(|err| AppError::from_sqlite("Error actualizando flashcard", err))?;

    if changed == 0 {
        Ok(None)
    } else {
        get_flashcard_with_item_sync(tx, id, &today_local)
    }
}

pub fn reset_flashcard_progress(
    tx: &Transaction<'_>,
    id: &str,
    local_date: &str,
) -> Result<Option<FlashcardWithItem>, AppError> {
    validate_iso_date_key(local_date).map_err(AppError::validation)?;
    let now = time::utc_now_iso();
    let changed = tx
        .prepare_cached(
            "UPDATE flashcards
             SET state = 'new',
                 due_date = ?1,
                 interval_days = 0,
                 ease_factor = ?2,
                 repetitions = 0,
                 lapses = 0,
                 last_reviewed_at = NULL,
                 updated_at = ?3
             WHERE id = ?4",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando reinicio de flashcard", err))?
        .execute(params![local_date, DEFAULT_EASE_FACTOR, now, id])
        .map_err(|err| AppError::from_sqlite("Error reiniciando flashcard", err))?;

    if changed == 0 {
        Ok(None)
    } else {
        get_flashcard_with_item_sync(tx, id, local_date)
    }
}

pub fn delete_flashcard(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.prepare_cached("DELETE FROM flashcards WHERE id = ?1")
        .map_err(|err| AppError::from_sqlite("Error preparando eliminación de flashcard", err))?
        .execute(params![id])
        .map_err(|err| AppError::from_sqlite("Error eliminando flashcard", err))?;
    Ok(())
}

pub fn review_flashcard(
    tx: &Transaction<'_>,
    input: ReviewFlashcardInput,
) -> Result<ReviewFlashcardResult, AppError> {
    validate_iso_date_key(&input.local_date).map_err(AppError::validation)?;
    if !(1..=4).contains(&input.rating) {
        return Err(AppError::validation(
            "Calificación de repaso inválida (debe ser entre 1 y 4).",
        ));
    }
    let duration_ms = input.review_duration_ms.unwrap_or(0).clamp(0, 3_600_000);

    let current_row: Option<(SrsCardState, i64)> = {
        let mut stmt = tx
            .prepare_cached(
                "SELECT state, repetitions, interval_days, ease_factor, lapses, due_date, is_suspended
                 FROM flashcards
                 WHERE id = ?1
                 LIMIT 1",
            )
            .map_err(|err| AppError::from_sqlite("Error consultando flashcard para repaso", err))?;
        stmt.query_row(params![&input.id], |r| {
            Ok((
                SrsCardState {
                    state: r.get(0)?,
                    repetitions: r.get(1)?,
                    interval_days: r.get(2)?,
                    ease_factor: r.get(3)?,
                    lapses: r.get(4)?,
                    due_date: Some(r.get(5)?),
                },
                r.get::<_, i64>(6)?,
            ))
        })
        .optional()
        .map_err(|err| AppError::from_sqlite("Error leyendo flashcard para repaso", err))?
    };

    let Some((current_state, is_suspended)) = current_row else {
        return Err(AppError::not_found("La flashcard seleccionada no existe."));
    };
    if is_suspended != 0 {
        return Err(AppError::conflict(
            "No se puede repasar una flashcard suspendida.",
        ));
    }

    let outcome =
        compute_sm2_review_for_card(&current_state, input.rating, &input.local_date, &input.id)?;
    let prev_clamped_ease = clamp_ease(current_state.ease_factor);
    let now = time::utc_now_iso();
    let review_id = uuid::Uuid::new_v4().to_string();

    tx.prepare_cached(
        "UPDATE flashcards
         SET state = ?1,
             due_date = ?2,
             interval_days = ?3,
             ease_factor = ?4,
             repetitions = ?5,
             lapses = ?6,
             last_reviewed_at = ?7,
             updated_at = ?7
         WHERE id = ?8",
    )
    .map_err(|err| AppError::from_sqlite("Error preparando actualización SM-2", err))?
    .execute(params![
        outcome.next_state,
        outcome.next_due_date,
        outcome.next_interval_days,
        outcome.next_ease_factor,
        outcome.next_repetitions,
        outcome.next_lapses,
        now,
        input.id
    ])
    .map_err(|err| AppError::from_sqlite("Error actualizando flashcard tras repaso", err))?;

    tx.prepare_cached(
        "INSERT INTO flashcard_reviews (
            id, flashcard_id, rating, prev_interval_days, next_interval_days,
            prev_ease_factor, next_ease_factor, review_duration_ms, local_date, reviewed_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )
    .map_err(|err| AppError::from_sqlite("Error preparando historial de repaso", err))?
    .execute(params![
        review_id,
        input.id,
        input.rating,
        current_state.interval_days.max(0),
        outcome.next_interval_days,
        prev_clamped_ease,
        outcome.next_ease_factor,
        duration_ms,
        input.local_date,
        now
    ])
    .map_err(|err| AppError::from_sqlite("Error guardando historial de repaso", err))?;

    let card = get_flashcard_with_item_sync(tx, &input.id, &input.local_date)?
        .ok_or_else(|| AppError::not_found("No se pudo cargar la flashcard actualizada."))?;

    Ok(ReviewFlashcardResult {
        card,
        review_id,
        next_interval_days: outcome.next_interval_days,
        next_due_date: outcome.next_due_date,
    })
}

pub fn get_flashcard_stats(
    tx: &Transaction<'_>,
    local_date: &str,
) -> Result<FlashcardStatsSummary, AppError> {
    validate_iso_date_key(local_date).map_err(AppError::validation)?;
    let tomorrow = time::add_days_to_iso_date(local_date, 1)?;
    let cutoff_30d = time::add_days_to_iso_date(local_date, -29)?;

    let (
        total_cards,
        due_today,
        new_cards,
        learning_cards,
        mature_cards,
        suspended_cards,
        due_tomorrow,
    ) = tx
        .prepare_cached(
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN is_suspended = 0 AND due_date <= ?1 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN is_suspended = 0 AND state = 'new' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN is_suspended = 0 AND state IN ('learning', 'relearning') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN is_suspended = 0 AND state = 'review' AND interval_days >= 21 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN is_suspended = 1 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN is_suspended = 0 AND due_date = ?2 THEN 1 ELSE 0 END), 0)
             FROM flashcards",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando métricas de flashcards", err))?
        .query_row(params![local_date, tomorrow], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })
        .map_err(|err| AppError::from_sqlite("Error consultando métricas de flashcards", err))?;

    let (reviewed_today, total_30d, passed_30d): (i64, i64, i64) = tx
        .prepare_cached(
            "SELECT
                COALESCE(SUM(CASE WHEN local_date = ?2 THEN 1 ELSE 0 END), 0),
                COUNT(*),
                COALESCE(SUM(CASE WHEN rating >= 2 THEN 1 ELSE 0 END), 0)
             FROM flashcard_reviews
             WHERE local_date >= ?1 AND local_date <= ?2",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando métricas de repasos", err))?
        .query_row(params![cutoff_30d, local_date], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .map_err(|err| AppError::from_sqlite("Error consultando métricas de repasos", err))?;

    let retention_rate_30d = if total_30d > 0 {
        ((passed_30d as f64 / total_30d as f64) * 1000.0).round() / 10.0
    } else {
        0.0
    };

    let review_dates: Vec<String> = {
        let mut stmt = tx
            .prepare_cached(
                "SELECT DISTINCT local_date
                 FROM flashcard_reviews
                 WHERE local_date <= ?1
                 ORDER BY local_date DESC
                 LIMIT 1000",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando racha de repaso", err))?;
        let rows = stmt
            .query_map(params![local_date], |r| r.get::<_, String>(0))
            .map_err(|err| AppError::from_sqlite("Error consultando racha de repaso", err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo racha de repaso", err))?
    };

    let review_streak_days = compute_review_streak(&review_dates, local_date);

    Ok(FlashcardStatsSummary {
        total_cards,
        due_today,
        new_cards,
        learning_cards,
        mature_cards,
        suspended_cards,
        reviewed_today,
        retention_rate_30d,
        review_streak_days,
        due_tomorrow,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn bulk_create_batch_inserts_dedups_and_rejects_suspended_review() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('b1', 'Libro SRS', 'Autor', 'books/b1.pdf', 'pdf')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO highlights (id, item_id, quote_text, note_markdown, page_number, color)
                 VALUES ('h1', 'b1', 'Primera cita importante', 'Pregunta 1', 10, 'amber'),
                        ('h2', 'b1', 'Segunda cita clave', '', 12, 'sage')",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        let created = pool
            .with_write_tx(|tx| {
                bulk_create_flashcards_from_highlights(
                    tx,
                    BulkCreateFlashcardsInput {
                        highlight_ids: vec![
                            "h1".to_string(),
                            "h2".to_string(),
                            "h1".to_string(),
                            "missing".to_string(),
                        ],
                        card_type: Some("qa".to_string()),
                        due_date: "2026-12-14".to_string(),
                        skip_existing: Some(true),
                    },
                )
            })
            .unwrap();
        assert_eq!(created.len(), 2);
        assert_eq!(created[0].rating_preview_days, [0, 1, 2, 4]);

        // Second pass with skip_existing skips both already created highlights
        let skipped = pool
            .with_write_tx(|tx| {
                bulk_create_flashcards_from_highlights(
                    tx,
                    BulkCreateFlashcardsInput {
                        highlight_ids: vec!["h1".to_string(), "h2".to_string()],
                        card_type: Some("qa".to_string()),
                        due_date: "2026-12-14".to_string(),
                        skip_existing: Some(true),
                    },
                )
            })
            .unwrap();
        assert!(skipped.is_empty());

        // Suspending a card blocks review_flashcard
        let card_id = created[0].card.id.clone();
        pool.with_write_tx(|tx| {
            let prep = prepare_flashcard_update(UpdateFlashcardInput {
                is_suspended: Some(true),
                ..Default::default()
            })?;
            apply_flashcard_update(tx, &card_id, prep)
        })
        .unwrap();
        let err = pool.with_write_tx(|tx| {
            review_flashcard(
                tx,
                ReviewFlashcardInput {
                    id: card_id,
                    rating: 3,
                    local_date: "2026-12-14".to_string(),
                    review_duration_ms: Some(1500),
                },
            )
        });
        assert!(err.is_err());
    }
}
