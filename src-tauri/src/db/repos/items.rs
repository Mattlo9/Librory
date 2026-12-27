use crate::db::dto::{
    CreateItemInput, FtsSearchResult, ItemFilePathsRow, ItemFilter, LibraryItem,
    LibraryItemWithRelations, NavigationCounts, SaveReadingProgressInput, UpdateItemInput,
};
use crate::db::repos::{
    clean_bounded_text, dedup_bulk_ids, map_library_item, validate_file_format,
    validate_item_status, validate_item_type, ITEMS_COLUMNS, ITEMS_COLUMNS_ALIASED,
    ITEMS_COLUMNS_ALIASED_NO_NOTES, MAX_AUTHOR_LEN, MAX_BULK_IDS, MAX_TEXT_FIELD_LEN,
    MAX_TITLE_LEN,
};
use crate::error::AppError;
use crate::time;
use crate::validation::{
    clamp_limit, normalize_article_source_url, normalize_optional_item_timestamp,
    sanitize_fts_query, validate_cover_preset, validate_cover_relative_path, validate_iso_date_key,
    validate_item_file_path, validate_item_id, validate_item_rating, validate_optional_file_hash,
    validate_publication_year,
};
use rusqlite::{
    params, params_from_iter, types::Value, Connection, OptionalExtension, Transaction,
};
use std::collections::{HashMap, HashSet};

fn resolve_order_clause(sort_by: Option<&str>, recent_only: bool) -> &'static str {
    if recent_only {
        return "ORDER BY i.last_opened_at DESC";
    }
    match sort_by {
        Some("title_asc") => "ORDER BY i.title COLLATE NOCASE ASC",
        Some("author_asc") => {
            "ORDER BY CASE WHEN i.author = '' THEN 1 ELSE 0 END, i.author COLLATE NOCASE ASC, i.title COLLATE NOCASE ASC"
        }
        Some("rating_desc") => {
            "ORDER BY CASE WHEN i.rating IS NULL THEN 1 ELSE 0 END, i.rating DESC, i.updated_at DESC"
        }
        Some("year_desc") => {
            "ORDER BY CASE WHEN i.publication_year IS NULL THEN 1 ELSE 0 END, i.publication_year DESC, i.title COLLATE NOCASE ASC"
        }
        _ => "ORDER BY i.created_at DESC",
    }
}

pub struct FilterSql {
    pub empty_result: bool,
    pub where_sql: String,
    pub params: Vec<Value>,
}

pub fn build_filter_sql(filter: &ItemFilter) -> Result<FilterSql, AppError> {
    let mut clauses = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    if let Some(ref shelf_ids) = filter.shelf_ids {
        if shelf_ids.is_empty() {
            return Ok(FilterSql {
                empty_result: true,
                where_sql: String::new(),
                params: Vec::new(),
            });
        }
        if shelf_ids.len() > MAX_BULK_IDS {
            return Err(AppError::validation("Demasiadas estanterías en el filtro."));
        }
        let mut seen = HashSet::with_capacity(shelf_ids.len());
        let unique: Vec<&str> = shelf_ids
            .iter()
            .filter(|id| !id.is_empty() && seen.insert(id.as_str()))
            .map(String::as_str)
            .collect();
        if unique.is_empty() {
            return Ok(FilterSql {
                empty_result: true,
                where_sql: String::new(),
                params: Vec::new(),
            });
        }
        if unique.len() == 1 {
            values.push(Value::Text(unique[0].to_string()));
            clauses.push(format!(
                "EXISTS (SELECT 1 FROM item_shelves ishf WHERE ishf.item_id = i.id AND ishf.shelf_id = ?{})",
                values.len()
            ));
        } else {
            let ids_json = serde_json::to_string(&unique)
                .map_err(|_| AppError::internal("Error serializando filtro de estanterías."))?;
            values.push(Value::Text(ids_json));
            clauses.push(format!(
                "EXISTS (SELECT 1 FROM item_shelves ishf WHERE ishf.item_id = i.id AND ishf.shelf_id IN (SELECT value FROM json_each(?{})))",
                values.len()
            ));
        }
    } else if let Some(ref shelf_id) = filter.shelf_id {
        if !shelf_id.is_empty() {
            values.push(Value::Text(shelf_id.clone()));
            clauses.push(format!(
                "EXISTS (SELECT 1 FROM item_shelves ishf WHERE ishf.item_id = i.id AND ishf.shelf_id = ?{})",
                values.len()
            ));
        }
    }

    if let Some(ref tag_id) = filter.tag_id {
        if !tag_id.is_empty() {
            values.push(Value::Text(tag_id.clone()));
            clauses.push(format!(
                "EXISTS (SELECT 1 FROM item_tags itag WHERE itag.item_id = i.id AND itag.tag_id = ?{})",
                values.len()
            ));
        }
    }

    if let Some(ref status) = filter.status {
        validate_item_status(status)?;
        values.push(Value::Text(status.clone()));
        clauses.push(format!("i.status = ?{}", values.len()));
    }

    if let Some(ref item_type) = filter.item_type {
        validate_item_type(item_type)?;
        values.push(Value::Text(item_type.clone()));
        clauses.push(format!("i.type = ?{}", values.len()));
    }

    if filter.favorite_only.unwrap_or(false) {
        clauses.push("i.is_favorite = 1".to_string());
    }

    if filter.recent_only.unwrap_or(false) {
        clauses.push("i.last_opened_at IS NOT NULL".to_string());
    }

    Ok(FilterSql {
        empty_result: false,
        where_sql: if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        },
        params: values,
    })
}

pub fn query_item_by_id_internal(
    conn: &Connection,
    id: &str,
) -> Result<Option<LibraryItem>, AppError> {
    let sql = format!("SELECT {ITEMS_COLUMNS} FROM items WHERE id = ?1 LIMIT 1");
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando consulta de libro", err))?;
    stmt.query_row(params![id], map_library_item)
        .optional()
        .map_err(|err| AppError::from_sqlite("Error consultando libro", err))
}

pub fn query_list_items_with_parts_opts(
    conn: &Connection,
    mut parts: FilterSql,
    sort_by: Option<&str>,
    recent_only: bool,
    limit: Option<i64>,
    include_notes: bool,
) -> Result<Vec<LibraryItem>, AppError> {
    if parts.empty_result {
        return Ok(Vec::new());
    }

    let order_sql = resolve_order_clause(sort_by, recent_only);
    let safe_limit = match limit {
        Some(limit_val) => clamp_limit(Some(limit_val), 500, 10_000),
        None => 50_000,
    };
    parts.params.push(Value::Integer(safe_limit));
    let limit_sql = format!("LIMIT ?{}", parts.params.len());

    let cols = if include_notes {
        ITEMS_COLUMNS_ALIASED
    } else {
        ITEMS_COLUMNS_ALIASED_NO_NOTES
    };
    let sql = format!(
        "SELECT {cols} FROM items i {} {} {}",
        parts.where_sql, order_sql, limit_sql
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando consulta de libros", err))?;
    let rows = stmt
        .query_map(params_from_iter(parts.params.iter()), map_library_item)
        .map_err(|err| AppError::from_sqlite("Error ejecutando consulta de libros", err))?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| AppError::from_sqlite("Error leyendo libro", err))?);
    }
    Ok(out)
}

pub fn query_list_items_with_parts(
    conn: &Connection,
    parts: FilterSql,
    sort_by: Option<&str>,
    recent_only: bool,
    limit: Option<i64>,
) -> Result<Vec<LibraryItem>, AppError> {
    query_list_items_with_parts_opts(conn, parts, sort_by, recent_only, limit, true)
}

pub fn list_items_with_relations_opts(
    tx: &Transaction<'_>,
    parts: FilterSql,
    sort_by: Option<&str>,
    recent_only: bool,
    limit: Option<i64>,
    include_notes: bool,
) -> Result<Vec<LibraryItemWithRelations>, AppError> {
    let items =
        query_list_items_with_parts_opts(tx, parts, sort_by, recent_only, limit, include_notes)?;
    if items.is_empty() {
        return Ok(Vec::new());
    }

    let mut shelves_by_item: HashMap<String, Vec<String>> = HashMap::with_capacity(items.len());
    let mut tags_by_item: HashMap<String, Vec<String>> = HashMap::with_capacity(items.len());

    if items.len() > 250 {
        let wanted_ids: HashSet<&str> = items.iter().map(|item| item.id.as_str()).collect();
        {
            let mut stmt_s = tx
                .prepare_cached("SELECT item_id, shelf_id FROM item_shelves")
                .map_err(|err| {
                    AppError::from_sqlite("Error consultando estanterías de libros", err)
                })?;
            let shelf_rows = stmt_s
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|err| {
                    AppError::from_sqlite("Error consultando estanterías de libros", err)
                })?;
            for pair in shelf_rows {
                let (item_id, shelf_id) = pair.map_err(|err| {
                    AppError::from_sqlite("Error leyendo estantería de libro", err)
                })?;
                if wanted_ids.contains(item_id.as_str()) {
                    shelves_by_item.entry(item_id).or_default().push(shelf_id);
                }
            }
        }
        {
            let mut stmt_t = tx
                .prepare_cached("SELECT item_id, tag_id FROM item_tags")
                .map_err(|err| {
                    AppError::from_sqlite("Error consultando etiquetas de libros", err)
                })?;
            let tag_rows = stmt_t
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|err| {
                    AppError::from_sqlite("Error consultando etiquetas de libros", err)
                })?;
            for pair in tag_rows {
                let (item_id, tag_id) = pair
                    .map_err(|err| AppError::from_sqlite("Error leyendo etiqueta de libro", err))?;
                if wanted_ids.contains(item_id.as_str()) {
                    tags_by_item.entry(item_id).or_default().push(tag_id);
                }
            }
        }
    } else {
        let item_ids: Vec<&str> = items.iter().map(|item| item.id.as_str()).collect();
        let ids_json = serde_json::to_string(&item_ids)
            .map_err(|_| AppError::internal("Error serializando IDs de recursos."))?;

        {
            let mut stmt_s = tx
                .prepare_cached(
                    "SELECT item_id, shelf_id
                     FROM item_shelves
                     WHERE item_id IN (SELECT value FROM json_each(?1))",
                )
                .map_err(|err| {
                    AppError::from_sqlite("Error consultando estanterías de libros", err)
                })?;
            let shelf_rows = stmt_s
                .query_map(params![&ids_json], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|err| {
                    AppError::from_sqlite("Error consultando estanterías de libros", err)
                })?;
            for pair in shelf_rows {
                let (item_id, shelf_id) = pair.map_err(|err| {
                    AppError::from_sqlite("Error leyendo estantería de libro", err)
                })?;
                shelves_by_item.entry(item_id).or_default().push(shelf_id);
            }
        }

        {
            let mut stmt_t = tx
                .prepare_cached(
                    "SELECT item_id, tag_id
                     FROM item_tags
                     WHERE item_id IN (SELECT value FROM json_each(?1))",
                )
                .map_err(|err| {
                    AppError::from_sqlite("Error consultando etiquetas de libros", err)
                })?;
            let tag_rows = stmt_t
                .query_map(params![&ids_json], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|err| {
                    AppError::from_sqlite("Error consultando etiquetas de libros", err)
                })?;
            for pair in tag_rows {
                let (item_id, tag_id) = pair
                    .map_err(|err| AppError::from_sqlite("Error leyendo etiqueta de libro", err))?;
                tags_by_item.entry(item_id).or_default().push(tag_id);
            }
        }
    }

    Ok(items
        .into_iter()
        .map(|item| {
            let shelf_ids = shelves_by_item.remove(&item.id).unwrap_or_default();
            let tag_ids = tags_by_item.remove(&item.id).unwrap_or_default();
            LibraryItemWithRelations {
                item,
                shelf_ids,
                tag_ids,
            }
        })
        .collect())
}

pub fn list_items_with_relations(
    tx: &Transaction<'_>,
    parts: FilterSql,
    sort_by: Option<&str>,
    recent_only: bool,
    limit: Option<i64>,
) -> Result<Vec<LibraryItemWithRelations>, AppError> {
    list_items_with_relations_opts(tx, parts, sort_by, recent_only, limit, true)
}

pub fn get_item_with_relations_by_id(
    tx: &Transaction<'_>,
    id: &str,
) -> Result<Option<LibraryItemWithRelations>, AppError> {
    let Some(item) = query_item_by_id_internal(tx, id)? else {
        return Ok(None);
    };

    let shelf_ids: Vec<String> = {
        let mut stmt_s = tx
            .prepare_cached("SELECT shelf_id FROM item_shelves WHERE item_id = ?1")
            .map_err(|err| AppError::from_sqlite("Error consultando estanterías del libro", err))?;
        let rows = stmt_s
            .query_map(params![id], |r| r.get::<_, String>(0))
            .map_err(|err| AppError::from_sqlite("Error consultando estanterías del libro", err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo estanterías del libro", err))?
    };

    let tag_ids: Vec<String> = {
        let mut stmt_t = tx
            .prepare_cached("SELECT tag_id FROM item_tags WHERE item_id = ?1")
            .map_err(|err| AppError::from_sqlite("Error consultando etiquetas del libro", err))?;
        let rows = stmt_t
            .query_map(params![id], |r| r.get::<_, String>(0))
            .map_err(|err| AppError::from_sqlite("Error consultando etiquetas del libro", err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo etiquetas del libro", err))?
    };

    Ok(Some(LibraryItemWithRelations {
        item,
        shelf_ids,
        tag_ids,
    }))
}

pub struct PreparedCreateItem {
    pub id: String,
    pub title: String,
    pub author: String,
    pub item_type: String,
    pub status: String,
    pub file_path: String,
    pub cover_path: Option<String>,
    pub cover_preset: Option<String>,
    pub file_format: String,
    pub file_hash: Option<String>,
    pub file_size: i64,
    pub page_count: i64,
    pub current_page: i64,
    pub is_favorite: i64,
    pub notes: String,
    pub source_url: Option<String>,
    pub rating: Option<i64>,
    pub publication_year: Option<i64>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub now: String,
}

pub fn prepare_create_item(input: CreateItemInput) -> Result<PreparedCreateItem, AppError> {
    let id = match input.id {
        Some(raw) => {
            validate_item_id(&raw).map_err(AppError::validation)?;
            raw
        }
        None => uuid::Uuid::new_v4().to_string(),
    };
    let title = clean_bounded_text(input.title.trim(), MAX_TITLE_LEN);
    if title.is_empty() {
        return Err(AppError::validation(
            "El título del recurso no puede estar vacío.",
        ));
    }
    let author = clean_bounded_text(input.author.as_deref().unwrap_or("").trim(), MAX_AUTHOR_LEN);
    let item_type =
        validate_item_type(input.item_type.as_deref().unwrap_or("unsorted"))?.to_string();
    let status = validate_item_status(input.status.as_deref().unwrap_or("inbox"))?.to_string();
    let file_format = validate_file_format(&input.file_format)?.to_string();
    validate_item_file_path(&input.file_path).map_err(AppError::validation)?;
    if let Some(ref cover) = input.cover_path {
        validate_cover_relative_path(cover).map_err(AppError::validation)?;
    }
    if let Some(ref preset) = input.cover_preset {
        validate_cover_preset(preset).map_err(AppError::validation)?;
    }
    let source_url = match input.source_url {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(normalize_article_source_url(trimmed).map_err(AppError::validation)?)
            }
        }
        None => None,
    };
    let file_hash = validate_optional_file_hash(input.file_hash)?;
    let rating = match input.rating {
        Some(r) => Some(validate_item_rating(r).map_err(AppError::validation)?),
        None => None,
    };
    let publication_year = match input.publication_year {
        Some(y) => Some(validate_publication_year(y).map_err(AppError::validation)?),
        None => None,
    };
    let now = time::utc_now_iso();
    let explicit_started_at = match input.started_at {
        Some(raw) => normalize_optional_item_timestamp(&raw).map_err(AppError::validation)?,
        None => None,
    };
    let started_at = explicit_started_at.or_else(|| {
        if status == "reading" {
            Some(now.clone())
        } else {
            None
        }
    });
    let explicit_finished_at = match input.finished_at {
        Some(raw) => normalize_optional_item_timestamp(&raw).map_err(AppError::validation)?,
        None => None,
    };
    let finished_at = explicit_finished_at.or_else(|| {
        if status == "finished" {
            Some(now.clone())
        } else {
            None
        }
    });

    Ok(PreparedCreateItem {
        id,
        title,
        author,
        item_type,
        status,
        file_path: input.file_path,
        cover_path: input.cover_path,
        cover_preset: input.cover_preset,
        file_format,
        file_hash,
        file_size: input.file_size.unwrap_or(0).max(0),
        page_count: input.page_count.unwrap_or(0).max(0),
        current_page: input.current_page.unwrap_or(0).max(0),
        is_favorite: if input.is_favorite.unwrap_or(0) == 1 {
            1
        } else {
            0
        },
        notes: clean_bounded_text(input.notes.as_deref().unwrap_or(""), MAX_TEXT_FIELD_LEN),
        source_url,
        rating,
        publication_year,
        started_at,
        finished_at,
        now,
    })
}

pub fn create_item(
    conn: &Connection,
    prepared: PreparedCreateItem,
) -> Result<LibraryItem, AppError> {
    let sql = format!(
        "INSERT INTO items (
            id, title, author, type, status, file_path, cover_path, cover_preset,
            file_format, file_hash, file_size, page_count, current_page,
            is_favorite, notes, source_url, rating, publication_year, started_at,
            finished_at, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?21)
         RETURNING {ITEMS_COLUMNS}"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("No se pudo preparar la creación del recurso", err))?;
    stmt.query_row(
        params![
            prepared.id,
            prepared.title,
            prepared.author,
            prepared.item_type,
            prepared.status,
            prepared.file_path,
            prepared.cover_path,
            prepared.cover_preset,
            prepared.file_format,
            prepared.file_hash,
            prepared.file_size,
            prepared.page_count,
            prepared.current_page,
            prepared.is_favorite,
            prepared.notes,
            prepared.source_url,
            prepared.rating,
            prepared.publication_year,
            prepared.started_at,
            prepared.finished_at,
            prepared.now,
        ],
        map_library_item,
    )
    .map_err(|err| AppError::from_sqlite("No se pudo guardar el recurso", err))
}

pub fn update_item(
    conn: &Connection,
    id: &str,
    patch: UpdateItemInput,
) -> Result<Option<LibraryItem>, AppError> {
    let mut assignments: Vec<String> = Vec::new();
    let mut values: Vec<Value> = Vec::new();
    let now = time::utc_now_iso();
    let has_explicit_started_at = patch.started_at.is_some();
    let has_explicit_finished_at = patch.finished_at.is_some();
    let mut assigned_started_at = false;

    if let Some(title) = patch.title {
        let cleaned = clean_bounded_text(title.trim(), MAX_TITLE_LEN);
        if cleaned.is_empty() {
            return Err(AppError::validation("El título no puede estar vacío."));
        }
        values.push(Value::Text(cleaned));
        assignments.push(format!("title = ?{}", values.len()));
    }
    if let Some(author) = patch.author {
        values.push(Value::Text(clean_bounded_text(
            author.trim(),
            MAX_AUTHOR_LEN,
        )));
        assignments.push(format!("author = ?{}", values.len()));
    }
    if let Some(item_type) = patch.item_type {
        validate_item_type(&item_type)?;
        values.push(Value::Text(item_type));
        assignments.push(format!("type = ?{}", values.len()));
    }
    if let Some(status) = patch.status {
        validate_item_status(&status)?;
        values.push(Value::Text(status.clone()));
        assignments.push(format!("status = ?{}", values.len()));
        if !has_explicit_finished_at {
            if status == "finished" {
                values.push(Value::Text(now.clone()));
                assignments.push(format!(
                    "finished_at = COALESCE(finished_at, ?{})",
                    values.len()
                ));
            } else {
                assignments.push("finished_at = NULL".to_string());
            }
        }
        if !has_explicit_started_at && status == "reading" {
            values.push(Value::Text(now.clone()));
            assignments.push(format!(
                "started_at = COALESCE(started_at, ?{})",
                values.len()
            ));
            assigned_started_at = true;
        }
    }
    if let Some(cover_opt) = patch.cover_path {
        if let Some(ref cover) = cover_opt {
            validate_cover_relative_path(cover).map_err(AppError::validation)?;
            values.push(Value::Text(cover.clone()));
        } else {
            values.push(Value::Null);
        }
        assignments.push(format!("cover_path = ?{}", values.len()));
    }
    if let Some(preset_opt) = patch.cover_preset {
        if let Some(ref preset) = preset_opt {
            validate_cover_preset(preset).map_err(AppError::validation)?;
            values.push(Value::Text(preset.clone()));
        } else {
            values.push(Value::Null);
        }
        assignments.push(format!("cover_preset = ?{}", values.len()));
    }
    if let Some(page_count) = patch.page_count {
        if page_count < 0 {
            return Err(AppError::validation(
                "El conteo de páginas no puede ser negativo.",
            ));
        }
        values.push(Value::Integer(page_count));
        assignments.push(format!("page_count = ?{}", values.len()));
    }
    if let Some(current_page) = patch.current_page {
        if current_page < 0 {
            return Err(AppError::validation(
                "La página actual no puede ser negativa.",
            ));
        }
        values.push(Value::Integer(current_page));
        assignments.push(format!("current_page = ?{}", values.len()));
    }
    if let Some(is_favorite) = patch.is_favorite {
        if is_favorite != 0 && is_favorite != 1 {
            return Err(AppError::validation("Valor de favorito inválido."));
        }
        values.push(Value::Integer(is_favorite));
        assignments.push(format!("is_favorite = ?{}", values.len()));
    }
    if let Some(notes) = patch.notes {
        values.push(Value::Text(clean_bounded_text(&notes, MAX_TEXT_FIELD_LEN)));
        assignments.push(format!("notes = ?{}", values.len()));
    }
    if let Some(last_opened_opt) = patch.last_opened_at {
        match last_opened_opt {
            Some(raw) => {
                match normalize_optional_item_timestamp(&raw).map_err(AppError::validation)? {
                    Some(ts) => {
                        values.push(Value::Text(ts));
                        let idx = values.len();
                        assignments.push(format!("last_opened_at = ?{idx}"));
                        if !has_explicit_started_at && !assigned_started_at {
                            assignments.push(format!("started_at = COALESCE(started_at, ?{idx})"));
                            assigned_started_at = true;
                        }
                    }
                    None => {
                        values.push(Value::Null);
                        assignments.push(format!("last_opened_at = ?{}", values.len()));
                    }
                }
            }
            None => {
                values.push(Value::Null);
                assignments.push(format!("last_opened_at = ?{}", values.len()));
            }
        }
    }
    if let Some(source_url_opt) = patch.source_url {
        match source_url_opt {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    values.push(Value::Null);
                } else {
                    let normalized =
                        normalize_article_source_url(trimmed).map_err(AppError::validation)?;
                    values.push(Value::Text(normalized));
                }
            }
            None => values.push(Value::Null),
        }
        assignments.push(format!("source_url = ?{}", values.len()));
    }
    if let Some(rating_opt) = patch.rating {
        match rating_opt {
            Some(r) => {
                let validated = validate_item_rating(r).map_err(AppError::validation)?;
                values.push(Value::Integer(validated));
            }
            None => values.push(Value::Null),
        }
        assignments.push(format!("rating = ?{}", values.len()));
    }
    if let Some(year_opt) = patch.publication_year {
        match year_opt {
            Some(y) => {
                let validated = validate_publication_year(y).map_err(AppError::validation)?;
                values.push(Value::Integer(validated));
            }
            None => values.push(Value::Null),
        }
        assignments.push(format!("publication_year = ?{}", values.len()));
    }
    if let Some(started_opt) = patch.started_at {
        match started_opt {
            Some(raw) => {
                match normalize_optional_item_timestamp(&raw).map_err(AppError::validation)? {
                    Some(ts) => values.push(Value::Text(ts)),
                    None => values.push(Value::Null),
                }
            }
            None => values.push(Value::Null),
        }
        assignments.push(format!("started_at = ?{}", values.len()));
    }
    if let Some(finished_opt) = patch.finished_at {
        match finished_opt {
            Some(raw) => {
                match normalize_optional_item_timestamp(&raw).map_err(AppError::validation)? {
                    Some(ts) => values.push(Value::Text(ts)),
                    None => values.push(Value::Null),
                }
            }
            None => values.push(Value::Null),
        }
        assignments.push(format!("finished_at = ?{}", values.len()));
    }
    let _ = assigned_started_at;

    if assignments.is_empty() {
        return query_item_by_id_internal(conn, id);
    }

    values.push(Value::Text(now));
    assignments.push(format!("updated_at = ?{}", values.len()));
    values.push(Value::Text(id.to_string()));

    let sql = format!(
        "UPDATE items SET {} WHERE id = ?{} RETURNING {ITEMS_COLUMNS}",
        assignments.join(", "),
        values.len()
    );
    // Dynamic SET combinations use `prepare()` so they never evict hot static queries.
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando actualización de recurso", err))?;
    stmt.query_row(params_from_iter(values.iter()), map_library_item)
        .optional()
        .map_err(|err| AppError::from_sqlite("Error actualizando recurso", err))
}

pub fn bulk_update_items_status(
    tx: &Transaction<'_>,
    ids: Vec<String>,
    status: &str,
) -> Result<(), AppError> {
    validate_item_status(status)?;
    let unique = dedup_bulk_ids(ids)?;
    if unique.is_empty() {
        return Ok(());
    }
    let ids_json = serde_json::to_string(&unique)
        .map_err(|_| AppError::internal("Error serializando IDs en lote."))?;
    let now = time::utc_now_iso();

    if status == "finished" {
        let mut stmt = tx
            .prepare_cached(
                "UPDATE items
                 SET status = ?1, finished_at = COALESCE(finished_at, ?2), updated_at = ?2
                 WHERE id IN (SELECT value FROM json_each(?3))",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando actualización en lote", err))?;
        stmt.execute(params![status, now, ids_json])
            .map_err(|err| AppError::from_sqlite("Error actualizando estados en lote", err))?;
    } else if status == "reading" {
        let mut stmt = tx
            .prepare_cached(
                "UPDATE items
                 SET status = ?1, finished_at = NULL, started_at = COALESCE(started_at, ?2), updated_at = ?2
                 WHERE id IN (SELECT value FROM json_each(?3))",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando actualización en lote", err))?;
        stmt.execute(params![status, now, ids_json])
            .map_err(|err| AppError::from_sqlite("Error actualizando estados en lote", err))?;
    } else {
        let mut stmt = tx
            .prepare_cached(
                "UPDATE items
                 SET status = ?1, finished_at = NULL, updated_at = ?2
                 WHERE id IN (SELECT value FROM json_each(?3))",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando actualización en lote", err))?;
        stmt.execute(params![status, now, ids_json])
            .map_err(|err| AppError::from_sqlite("Error actualizando estados en lote", err))?;
    }
    Ok(())
}

pub fn bulk_delete_items(
    tx: &Transaction<'_>,
    ids: Vec<String>,
) -> Result<Vec<ItemFilePathsRow>, AppError> {
    let unique = dedup_bulk_ids(ids)?;
    if unique.is_empty() {
        return Ok(Vec::new());
    }
    let ids_json = serde_json::to_string(&unique)
        .map_err(|_| AppError::internal("Error serializando IDs para eliminación."))?;

    let mut stmt = tx
        .prepare_cached(
            "DELETE FROM items
             WHERE id IN (SELECT value FROM json_each(?1))
             RETURNING id, file_path, cover_path",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando eliminación en lote", err))?;
    let mapped = stmt
        .query_map(params![ids_json], |r| {
            Ok(ItemFilePathsRow {
                id: r.get(0)?,
                file_path: r.get(1)?,
                cover_path: r.get(2)?,
            })
        })
        .map_err(|err| AppError::from_sqlite("Error ejecutando eliminación en lote", err))?;
    mapped
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo rutas eliminadas", err))
}

pub fn save_reading_progress(
    tx: &Transaction<'_>,
    input: SaveReadingProgressInput,
) -> Result<Option<LibraryItem>, AppError> {
    if !input.current_page.is_finite() {
        return Err(AppError::validation(
            "La página actual no es un número válido.",
        ));
    }
    let input_page_count = match input.page_count {
        Some(v) if v.is_finite() && v > 0.0 => Some(v.floor() as i64),
        Some(v) if !v.is_finite() => {
            return Err(AppError::validation(
                "El total de páginas no es un número válido.",
            ))
        }
        _ => None,
    };

    let existing: Option<(i64, String, Option<String>, Option<String>)> = {
        let mut stmt = tx
            .prepare_cached(
                "SELECT page_count, status, finished_at, started_at FROM items WHERE id = ?1 LIMIT 1",
            )
            .map_err(|err| AppError::from_sqlite("Error consultando progreso actual", err))?;
        stmt.query_row(params![&input.item_id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })
        .optional()
        .map_err(|err| AppError::from_sqlite("Error leyendo progreso actual", err))?
    };

    let Some((existing_page_count, existing_status, existing_finished_at, existing_started_at)) =
        existing
    else {
        return Ok(None);
    };

    let resolved_page_count = input_page_count.unwrap_or(existing_page_count).max(0);
    let floored_page = (input.current_page.floor() as i64).max(1);
    let clamped_page = if resolved_page_count > 0 {
        floored_page.min(resolved_page_count)
    } else {
        floored_page
    };

    let next_status = match input.mark_finished {
        Some(true) => "finished",
        Some(false) if existing_status == "finished" => "reading",
        None if existing_status == "inbox" || existing_status == "to_read" => "reading",
        _ => existing_status.as_str(),
    };

    let now = time::utc_now_iso();
    let next_started_at = existing_started_at.or_else(|| Some(now.clone()));
    let next_finished_at = if next_status == "finished" {
        existing_finished_at.or_else(|| Some(now.clone()))
    } else {
        None
    };

    let update_sql = format!(
        "UPDATE items
         SET current_page = ?1,
             page_count = ?2,
             status = ?3,
             started_at = ?4,
             finished_at = ?5,
             last_opened_at = ?6,
             updated_at = ?6
         WHERE id = ?7
         RETURNING {ITEMS_COLUMNS}"
    );
    let mut stmt = tx
        .prepare_cached(&update_sql)
        .map_err(|err| AppError::from_sqlite("Error preparando progreso de lectura", err))?;
    stmt.query_row(
        params![
            clamped_page,
            resolved_page_count,
            next_status,
            next_started_at,
            next_finished_at,
            now,
            input.item_id
        ],
        map_library_item,
    )
    .optional()
    .map_err(|err| AppError::from_sqlite("Error guardando progreso de lectura", err))
}

pub fn search_items_fts(
    conn: &Connection,
    query: &str,
    limit: Option<i64>,
) -> Result<Vec<FtsSearchResult>, AppError> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }
    let safe_limit = clamp_limit(limit, 40, 200);
    let sql = format!(
        "SELECT {ITEMS_COLUMNS_ALIASED}, bm25(items_fts) AS fts_rank
         FROM items_fts
         INNER JOIN items i ON i.rowid = items_fts.rowid
         WHERE items_fts MATCH ?1
         ORDER BY fts_rank ASC
         LIMIT ?2"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando búsqueda FTS5", err))?;
    let rows = stmt
        .query_map(params![match_expr, safe_limit], |r| {
            let item = map_library_item(r)?;
            let rank: f64 = r.get(23)?;
            Ok(FtsSearchResult { item, rank })
        })
        .map_err(|err| AppError::from_sqlite("Error ejecutando búsqueda FTS5", err))?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| AppError::from_sqlite("Error leyendo resultado FTS5", err))?);
    }
    Ok(out)
}

pub type ItemTypeAndStatusCounts = (HashMap<String, i64>, HashMap<String, i64>);

pub fn get_item_type_and_status_counts(
    conn: &Connection,
    filter: &ItemFilter,
) -> Result<ItemTypeAndStatusCounts, AppError> {
    if let Some(ref status) = filter.status {
        validate_item_status(status)?;
    }
    if let Some(ref item_type) = filter.item_type {
        validate_item_type(item_type)?;
    }

    let mut base_filter = filter.clone();
    base_filter.item_type = None;
    base_filter.status = None;
    let parts = build_filter_sql(&base_filter)?;

    let mut counts_by_type: HashMap<String, i64> = [
        "all", "book", "summary", "article", "paper", "course", "unsorted",
    ]
    .into_iter()
    .map(|k| (k.to_string(), 0))
    .collect();
    let mut counts_by_status: HashMap<String, i64> = [
        "all",
        "inbox",
        "to_read",
        "reading",
        "reference",
        "finished",
    ]
    .into_iter()
    .map(|k| (k.to_string(), 0))
    .collect();

    if parts.empty_result {
        return Ok((counts_by_type, counts_by_status));
    }

    let sql = format!(
        "SELECT i.type, i.status, COUNT(*) AS count FROM items i {} GROUP BY i.type, i.status",
        parts.where_sql
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error contando recursos por tipo y estado", err))?;
    let rows = stmt
        .query_map(params_from_iter(parts.params.iter()), |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .map_err(|err| AppError::from_sqlite("Error contando recursos por tipo y estado", err))?;

    let mut type_total = 0i64;
    let mut status_total = 0i64;
    let filter_status = filter.status.as_deref();
    let filter_type = filter.item_type.as_deref();

    for row in rows {
        let (item_type, item_status, count) =
            row.map_err(|err| AppError::from_sqlite("Error leyendo conteo", err))?;
        if filter_status.is_none_or(|s| s == item_status.as_str()) {
            *counts_by_type.entry(item_type.clone()).or_insert(0) += count;
            type_total += count;
        }
        if filter_type.is_none_or(|t| t == item_type.as_str()) {
            *counts_by_status.entry(item_status).or_insert(0) += count;
            status_total += count;
        }
    }

    counts_by_type.insert("all".to_string(), type_total);
    counts_by_status.insert("all".to_string(), status_total);
    Ok((counts_by_type, counts_by_status))
}

pub fn get_item_counts_by_type(
    conn: &Connection,
    filter: ItemFilter,
) -> Result<HashMap<String, i64>, AppError> {
    let mut f = filter;
    f.item_type = None;
    let parts = build_filter_sql(&f)?;

    let mut counts: HashMap<String, i64> = [
        "all", "book", "summary", "article", "paper", "course", "unsorted",
    ]
    .into_iter()
    .map(|k| (k.to_string(), 0))
    .collect();

    if parts.empty_result {
        return Ok(counts);
    }

    let sql = format!(
        "SELECT i.type, COUNT(*) AS count FROM items i {} GROUP BY i.type",
        parts.where_sql
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error contando recursos por tipo", err))?;
    let rows = stmt
        .query_map(params_from_iter(parts.params.iter()), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })
        .map_err(|err| AppError::from_sqlite("Error contando recursos por tipo", err))?;

    let mut total = 0i64;
    for row in rows {
        let (k, c) = row.map_err(|err| AppError::from_sqlite("Error leyendo conteo", err))?;
        counts.insert(k, c);
        total += c;
    }
    counts.insert("all".to_string(), total);
    Ok(counts)
}

pub fn get_item_counts_by_status(
    conn: &Connection,
    filter: ItemFilter,
) -> Result<HashMap<String, i64>, AppError> {
    let mut f = filter;
    f.status = None;
    let parts = build_filter_sql(&f)?;

    let mut counts: HashMap<String, i64> = [
        "all",
        "inbox",
        "to_read",
        "reading",
        "reference",
        "finished",
    ]
    .into_iter()
    .map(|k| (k.to_string(), 0))
    .collect();

    if parts.empty_result {
        return Ok(counts);
    }

    let sql = format!(
        "SELECT i.status, COUNT(*) AS count FROM items i {} GROUP BY i.status",
        parts.where_sql
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error contando recursos por estado", err))?;
    let rows = stmt
        .query_map(params_from_iter(parts.params.iter()), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })
        .map_err(|err| AppError::from_sqlite("Error contando recursos por estado", err))?;

    let mut total = 0i64;
    for row in rows {
        let (k, c) = row.map_err(|err| AppError::from_sqlite("Error leyendo conteo", err))?;
        counts.insert(k, c);
        total += c;
    }
    counts.insert("all".to_string(), total);
    Ok(counts)
}

pub fn get_navigation_counts(
    conn: &Connection,
    local_date: Option<&str>,
) -> Result<NavigationCounts, AppError> {
    if let Some(d) = local_date {
        validate_iso_date_key(d).map_err(AppError::validation)?;
    }
    let mut stmt = conn
        .prepare_cached(
            "SELECT
                (SELECT COUNT(*) FROM items WHERE status = 'inbox'),
                (SELECT COUNT(*) FROM items),
                (SELECT COUNT(*) FROM items WHERE is_favorite = 1),
                (SELECT COUNT(*) FROM items WHERE last_opened_at IS NOT NULL),
                (SELECT COUNT(*) FROM highlights),
                (SELECT COUNT(*) FROM notes),
                (SELECT COUNT(*) FROM flashcards WHERE is_suspended = 0 AND due_date <= COALESCE(?1, date('now', 'localtime')))",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando conteos de navegación", err))?;
    stmt.query_row(params![local_date], |r| {
        Ok(NavigationCounts {
            inbox: r.get(0)?,
            all: r.get(1)?,
            favorites: r.get(2)?,
            recent: r.get(3)?,
            highlights: r.get(4)?,
            notes: r.get(5)?,
            due_flashcards: r.get(6)?,
        })
    })
    .map_err(|err| AppError::from_sqlite("Error consultando conteos de navegación", err))
}

pub fn has_sample_items(conn: &Connection) -> Result<bool, AppError> {
    let mut stmt = conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE file_path GLOB 'sample/*')")
        .map_err(|err| AppError::from_sqlite("Error verificando colección de ejemplo", err))?;
    let exists: i64 = stmt
        .query_row([], |r| r.get(0))
        .map_err(|err| AppError::from_sqlite("Error consultando colección de ejemplo", err))?;
    Ok(exists != 0)
}

pub fn has_file_hash(conn: &Connection, file_hash: &str) -> Result<bool, AppError> {
    let mut stmt = conn
        .prepare_cached("SELECT 1 FROM items WHERE file_hash = ?1 LIMIT 1")
        .map_err(|err| AppError::from_sqlite("Error verificando duplicado", err))?;
    let found = stmt
        .query_row(params![file_hash], |_| Ok(()))
        .optional()
        .map_err(|err| AppError::from_sqlite("Error consultando duplicado", err))?;
    Ok(found.is_some())
}

pub fn list_referenced_storage_paths(conn: &Connection) -> Result<HashSet<String>, AppError> {
    let mut paths = HashSet::new();
    let mut stmt = conn
        .prepare_cached("SELECT file_path, cover_path FROM items")
        .map_err(|err| AppError::from_sqlite("Error consultando archivos referenciados", err))?;
    let rows = stmt
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(|err| AppError::from_sqlite("Error leyendo archivos referenciados", err))?;
    for row in rows {
        let (file_path, cover_path) =
            row.map_err(|err| AppError::from_sqlite("Error leyendo rutas referenciadas", err))?;
        if file_path.starts_with("books/") {
            paths.insert(file_path);
        }
        if let Some(cover) = cover_path {
            if cover.starts_with("covers/") {
                paths.insert(cover);
            }
        }
    }
    Ok(paths)
}

pub fn find_items_by_source_url(
    conn: &Connection,
    raw_url: &str,
) -> Result<Vec<LibraryItem>, AppError> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let Ok(normalized) = normalize_article_source_url(trimmed) else {
        return Ok(Vec::new());
    };
    let sql = format!(
        "SELECT {ITEMS_COLUMNS}
         FROM items
         WHERE source_url = ?1 OR source_url = ?2
         ORDER BY created_at DESC
         LIMIT 5"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando búsqueda por URL", err))?;
    let rows = stmt
        .query_map(params![normalized, trimmed], map_library_item)
        .map_err(|err| AppError::from_sqlite("Error buscando artículos por URL", err))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| AppError::from_sqlite("Error leyendo artículo por URL", err))?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn finished_at_is_frozen_across_non_status_edits_and_cleared_on_reopen() {
        let pool = DbPool::open_in_memory().unwrap();
        let created = pool
            .with_write(|conn| {
                let prepared = prepare_create_item(CreateItemInput {
                    id: Some("item-fin".to_string()),
                    title: "Libro Terminado".to_string(),
                    author: Some("Autor".to_string()),
                    item_type: Some("book".to_string()),
                    status: Some("finished".to_string()),
                    file_path: "books/item-fin.pdf".to_string(),
                    cover_path: None,
                    cover_preset: None,
                    file_format: "pdf".to_string(),
                    file_hash: None,
                    file_size: Some(1024),
                    page_count: Some(200),
                    current_page: Some(200),
                    is_favorite: Some(0),
                    notes: None,
                    source_url: None,
                    rating: None,
                    publication_year: None,
                    started_at: None,
                    finished_at: None,
                })?;
                create_item(conn, prepared)
            })
            .unwrap();
        let initial_finished_at = created.finished_at.clone().expect("finished_at on create");

        // Editing title/tags must NOT alter finished_at
        let after_title = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "item-fin",
                    UpdateItemInput {
                        title: Some("Libro Editado".to_string()),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert_eq!(after_title.finished_at.as_ref(), Some(&initial_finished_at));

        // Transitioning back to 'reading' clears finished_at
        let reopened = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "item-fin",
                    UpdateItemInput {
                        status: Some("reading".to_string()),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert!(reopened.finished_at.is_none());

        // Transitioning back to 'finished' via save_reading_progress restores finished_at
        let refinished = pool
            .with_write_tx(|tx| {
                save_reading_progress(
                    tx,
                    SaveReadingProgressInput {
                        item_id: "item-fin".to_string(),
                        current_page: 200.0,
                        page_count: None,
                        mark_finished: Some(true),
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert!(refinished.finished_at.is_some());
    }

    #[test]
    fn cover_preset_create_update_clear_fts_and_validation() {
        let pool = DbPool::open_in_memory().unwrap();

        let bad_create = prepare_create_item(CreateItemInput {
            id: Some("item-bad-preset".to_string()),
            title: "Mal Preset".to_string(),
            author: None,
            item_type: Some("book".to_string()),
            status: Some("inbox".to_string()),
            file_path: "books/item-bad-preset.pdf".to_string(),
            cover_path: None,
            cover_preset: Some("invalid:neon".to_string()),
            file_format: "pdf".to_string(),
            file_hash: None,
            file_size: Some(128),
            page_count: Some(10),
            current_page: Some(0),
            is_favorite: Some(0),
            notes: None,
            source_url: None,
            rating: None,
            publication_year: None,
            started_at: None,
            finished_at: None,
        });
        assert!(bad_create.is_err());

        let created = pool
            .with_write(|conn| {
                let prepared = prepare_create_item(CreateItemInput {
                    id: Some("item-preset".to_string()),
                    title: "Editorial Arquitectura".to_string(),
                    author: Some("Autora".to_string()),
                    item_type: Some("book".to_string()),
                    status: Some("to_read".to_string()),
                    file_path: "books/item-preset.epub".to_string(),
                    cover_path: None,
                    cover_preset: Some("editorial:indigo".to_string()),
                    file_format: "epub".to_string(),
                    file_hash: None,
                    file_size: Some(512),
                    page_count: Some(12),
                    current_page: Some(0),
                    is_favorite: Some(0),
                    notes: None,
                    source_url: None,
                    rating: None,
                    publication_year: None,
                    started_at: None,
                    finished_at: None,
                })?;
                create_item(conn, prepared)
            })
            .unwrap();
        assert_eq!(created.cover_preset.as_deref(), Some("editorial:indigo"));

        let fts_hits = pool
            .with_read(|conn| search_items_fts(conn, "Arquitectura", Some(10)))
            .unwrap();
        assert_eq!(fts_hits.len(), 1);
        assert_eq!(
            fts_hits[0].item.cover_preset.as_deref(),
            Some("editorial:indigo")
        );

        let updated = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "item-preset",
                    UpdateItemInput {
                        cover_preset: Some(Some("framed:crimson".to_string())),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert_eq!(updated.cover_preset.as_deref(), Some("framed:crimson"));

        let bad_update = pool.with_write(|conn| {
            update_item(
                conn,
                "item-preset",
                UpdateItemInput {
                    cover_preset: Some(Some("editorial:badpalette".to_string())),
                    ..Default::default()
                },
            )
        });
        assert!(bad_update.is_err());

        let cleared = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "item-preset",
                    UpdateItemInput {
                        cover_preset: Some(None),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert!(cleared.cover_preset.is_none());
    }

    #[test]
    fn source_url_create_update_clear_lookup_and_validation() {
        let pool = DbPool::open_in_memory().unwrap();

        let bad_create = prepare_create_item(CreateItemInput {
            id: Some("art-bad".to_string()),
            title: "Mal enlace".to_string(),
            author: None,
            item_type: Some("article".to_string()),
            status: Some("inbox".to_string()),
            file_path: "books/art-bad.epub".to_string(),
            cover_path: None,
            cover_preset: None,
            file_format: "epub".to_string(),
            file_hash: None,
            file_size: Some(128),
            page_count: Some(1),
            current_page: Some(0),
            is_favorite: Some(0),
            notes: None,
            source_url: Some("javascript:alert(1)".to_string()),
            rating: None,
            publication_year: None,
            started_at: None,
            finished_at: None,
        });
        assert!(bad_create.is_err());

        let created = pool
            .with_write(|conn| {
                let prepared = prepare_create_item(CreateItemInput {
                    id: Some("art-1".to_string()),
                    title: "Artículo Offline".to_string(),
                    author: Some("Autora Web".to_string()),
                    item_type: Some("article".to_string()),
                    status: Some("inbox".to_string()),
                    file_path: "books/art-1.epub".to_string(),
                    cover_path: None,
                    cover_preset: None,
                    file_format: "epub".to_string(),
                    file_hash: None,
                    file_size: Some(1024),
                    page_count: Some(1),
                    current_page: Some(0),
                    is_favorite: Some(0),
                    notes: None,
                    source_url: Some(
                        "https://example.org/essays/offline/?utm_source=hn#intro".to_string(),
                    ),
                    rating: None,
                    publication_year: None,
                    started_at: None,
                    finished_at: None,
                })?;
                create_item(conn, prepared)
            })
            .unwrap();
        assert_eq!(
            created.source_url.as_deref(),
            Some("https://example.org/essays/offline")
        );

        let matches = pool
            .with_read(|conn| {
                find_items_by_source_url(
                    conn,
                    "https://example.org/essays/offline?fbclid=xyz#other",
                )
            })
            .unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].id, "art-1");

        let bad_update = pool.with_write(|conn| {
            update_item(
                conn,
                "art-1",
                UpdateItemInput {
                    source_url: Some(Some("http://localhost:8080/secret".to_string())),
                    ..Default::default()
                },
            )
        });
        assert!(bad_update.is_err());

        let cleared = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "art-1",
                    UpdateItemInput {
                        source_url: Some(None),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert!(cleared.source_url.is_none());
    }

    #[test]
    fn rating_year_reading_dates_lifecycle_and_sorting() {
        let pool = DbPool::open_in_memory().unwrap();

        // Validation rejects out-of-range rating and publication_year on create
        assert!(prepare_create_item(CreateItemInput {
            id: Some("bad-rating".to_string()),
            title: "Bad Rating".to_string(),
            author: None,
            item_type: Some("book".to_string()),
            status: Some("inbox".to_string()),
            file_path: "books/bad-rating.pdf".to_string(),
            cover_path: None,
            cover_preset: None,
            file_format: "pdf".to_string(),
            file_hash: None,
            file_size: Some(100),
            page_count: Some(10),
            current_page: Some(0),
            is_favorite: Some(0),
            notes: None,
            source_url: None,
            rating: Some(6),
            publication_year: None,
            started_at: None,
            finished_at: None,
        })
        .is_err());

        assert!(prepare_create_item(CreateItemInput {
            id: Some("bad-year".to_string()),
            title: "Bad Year".to_string(),
            author: None,
            item_type: Some("book".to_string()),
            status: Some("inbox".to_string()),
            file_path: "books/bad-year.pdf".to_string(),
            cover_path: None,
            cover_preset: None,
            file_format: "pdf".to_string(),
            file_hash: None,
            file_size: Some(100),
            page_count: Some(10),
            current_page: Some(0),
            is_favorite: Some(0),
            notes: None,
            source_url: None,
            rating: None,
            publication_year: Some(2200),
            started_at: None,
            finished_at: None,
        })
        .is_err());

        // Create three items with distinct ratings/years (including NULLs)
        pool.with_write(|conn| {
            let i1 = prepare_create_item(CreateItemInput {
                id: Some("m-1".to_string()),
                title: "Sistemas".to_string(),
                author: Some("Donella Meadows".to_string()),
                item_type: Some("book".to_string()),
                status: Some("to_read".to_string()),
                file_path: "books/m-1.epub".to_string(),
                cover_path: None,
                cover_preset: None,
                file_format: "epub".to_string(),
                file_hash: None,
                file_size: Some(100),
                page_count: Some(240),
                current_page: Some(0),
                is_favorite: Some(0),
                notes: None,
                source_url: None,
                rating: Some(5),
                publication_year: Some(2008),
                started_at: None,
                finished_at: None,
            })?;
            create_item(conn, i1)?;

            let i2 = prepare_create_item(CreateItemInput {
                id: Some("m-2".to_string()),
                title: "Diseño".to_string(),
                author: Some("Autora".to_string()),
                item_type: Some("paper".to_string()),
                status: Some("inbox".to_string()),
                file_path: "books/m-2.pdf".to_string(),
                cover_path: None,
                cover_preset: None,
                file_format: "pdf".to_string(),
                file_hash: None,
                file_size: Some(100),
                page_count: Some(20),
                current_page: Some(0),
                is_favorite: Some(0),
                notes: None,
                source_url: None,
                rating: Some(3),
                publication_year: Some(2024),
                started_at: None,
                finished_at: None,
            })?;
            create_item(conn, i2)?;

            let i3 = prepare_create_item(CreateItemInput {
                id: Some("m-3".to_string()),
                title: "Sin datos".to_string(),
                author: None,
                item_type: Some("unsorted".to_string()),
                status: Some("inbox".to_string()),
                file_path: "books/m-3.pdf".to_string(),
                cover_path: None,
                cover_preset: None,
                file_format: "pdf".to_string(),
                file_hash: None,
                file_size: Some(100),
                page_count: Some(10),
                current_page: Some(0),
                is_favorite: Some(0),
                notes: None,
                source_url: None,
                rating: None,
                publication_year: None,
                started_at: None,
                finished_at: None,
            })?;
            create_item(conn, i3)?;
            Ok(())
        })
        .unwrap();

        // Transitioning m-1 to 'reading' auto-fills started_at
        let reading = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "m-1",
                    UpdateItemInput {
                        status: Some("reading".to_string()),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        let auto_started_at = reading
            .started_at
            .clone()
            .expect("started_at auto-filled on reading");

        // Transitioning m-1 to 'finished' preserves started_at and sets finished_at
        let finished = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "m-1",
                    UpdateItemInput {
                        status: Some("finished".to_string()),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert_eq!(finished.started_at.as_ref(), Some(&auto_started_at));
        assert!(finished.finished_at.is_some());

        // External open (last_opened_at) auto-fills started_at on m-2 when empty
        let opened = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "m-2",
                    UpdateItemInput {
                        last_opened_at: Some(Some("2026-12-20T09:00:00.000Z".to_string())),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert_eq!(
            opened.started_at.as_deref(),
            Some("2026-12-20T09:00:00.000Z")
        );

        // save_reading_progress auto-fills started_at on m-3 when empty
        let progressed = pool
            .with_write_tx(|tx| {
                save_reading_progress(
                    tx,
                    SaveReadingProgressInput {
                        item_id: "m-3".to_string(),
                        current_page: 2.0,
                        page_count: None,
                        mark_finished: None,
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert!(progressed.started_at.is_some());

        // Manual override with YYYY-MM-DD and clearing rating/year/dates works
        let manual = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "m-1",
                    UpdateItemInput {
                        started_at: Some(Some("2025-01-15".to_string())),
                        finished_at: Some(Some("2025-02-01".to_string())),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert_eq!(
            manual.started_at.as_deref(),
            Some("2025-01-15T12:00:00.000Z")
        );
        assert_eq!(
            manual.finished_at.as_deref(),
            Some("2025-02-01T12:00:00.000Z")
        );

        let cleared_dates = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "m-1",
                    UpdateItemInput {
                        started_at: Some(None),
                        finished_at: Some(None),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert!(cleared_dates.started_at.is_none());
        assert!(cleared_dates.finished_at.is_none());

        // Reject invalid rating/year on update
        assert!(pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "m-1",
                    UpdateItemInput {
                        rating: Some(Some(0)),
                        ..Default::default()
                    },
                )
            })
            .is_err());
        assert!(pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "m-1",
                    UpdateItemInput {
                        publication_year: Some(Some(0)),
                        ..Default::default()
                    },
                )
            })
            .is_err());

        // Sorting rating_desc and year_desc puts NULLs LAST
        let by_rating = pool
            .with_read(|conn| {
                let parts = build_filter_sql(&ItemFilter::default())?;
                query_list_items_with_parts(conn, parts, Some("rating_desc"), false, None)
            })
            .unwrap();
        assert_eq!(
            by_rating.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
            vec!["m-1", "m-2", "m-3"]
        );

        let by_year = pool
            .with_read(|conn| {
                let parts = build_filter_sql(&ItemFilter::default())?;
                query_list_items_with_parts(conn, parts, Some("year_desc"), false, None)
            })
            .unwrap();
        assert_eq!(
            by_year.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
            vec!["m-2", "m-1", "m-3"]
        );

        // Clearing rating and publication_year sets them to NULL
        let cleared_meta = pool
            .with_write(|conn| {
                update_item(
                    conn,
                    "m-2",
                    UpdateItemInput {
                        rating: Some(None),
                        publication_year: Some(None),
                        ..Default::default()
                    },
                )
            })
            .unwrap()
            .unwrap();
        assert!(cleared_meta.rating.is_none());
        assert!(cleared_meta.publication_year.is_none());

        // FTS5 rank column offset (23) works cleanly with the new columns
        let fts_hits = pool
            .with_read(|conn| search_items_fts(conn, "Sistemas", Some(5)))
            .unwrap();
        assert_eq!(fts_hits.len(), 1);
        assert_eq!(fts_hits[0].item.rating, Some(5));
        assert_eq!(fts_hits[0].item.publication_year, Some(2008));
    }

    #[test]
    fn enforces_list_limit_clamping_file_hash_and_last_opened_validation() {
        let pool = DbPool::open_in_memory().unwrap();

        // Blank file_hash values normalize to None, while malformed hashes are rejected
        for blank_hash in ["", "   "] {
            let prep = prepare_create_item(CreateItemInput {
                id: Some("blank-hash".to_string()),
                title: "Blank Hash".to_string(),
                author: None,
                item_type: None,
                status: None,
                file_path: "books/blank-hash.pdf".to_string(),
                cover_path: None,
                cover_preset: None,
                file_format: "pdf".to_string(),
                file_hash: Some(blank_hash.to_string()),
                file_size: Some(10),
                page_count: Some(1),
                current_page: Some(0),
                is_favorite: Some(0),
                notes: None,
                source_url: None,
                rating: None,
                publication_year: None,
                started_at: None,
                finished_at: None,
            })
            .unwrap();
            assert!(prep.file_hash.is_none());
        }

        for bad_hash in ["abc123", &"z".repeat(64)] {
            assert!(prepare_create_item(CreateItemInput {
                id: Some("bad-hash".to_string()),
                title: "Bad Hash".to_string(),
                author: None,
                item_type: None,
                status: None,
                file_path: "books/bad-hash.pdf".to_string(),
                cover_path: None,
                cover_preset: None,
                file_format: "pdf".to_string(),
                file_hash: Some(bad_hash.to_string()),
                file_size: Some(10),
                page_count: Some(1),
                current_page: Some(0),
                is_favorite: Some(0),
                notes: None,
                source_url: None,
                rating: None,
                publication_year: None,
                started_at: None,
                finished_at: None,
            })
            .is_err());
        }

        // Normalize valid uppercase 64-hex file_hash to lowercase
        let upper_hash = "A".repeat(64);
        let prepared = prepare_create_item(CreateItemInput {
            id: Some("hash-ok".to_string()),
            title: "Hash OK".to_string(),
            author: None,
            item_type: None,
            status: None,
            file_path: "books/hash-ok.pdf".to_string(),
            cover_path: None,
            cover_preset: None,
            file_format: "pdf".to_string(),
            file_hash: Some(format!("  {upper_hash}  ")),
            file_size: Some(10),
            page_count: Some(1),
            current_page: Some(0),
            is_favorite: Some(0),
            notes: None,
            source_url: None,
            rating: None,
            publication_year: None,
            started_at: None,
            finished_at: None,
        })
        .unwrap();
        assert_eq!(prepared.file_hash.as_deref(), Some("a".repeat(64).as_str()));

        pool.with_write(|conn| {
            create_item(conn, prepared)?;
            // Reject malformed last_opened_at values
            assert!(update_item(
                conn,
                "hash-ok",
                UpdateItemInput {
                    last_opened_at: Some(Some("not-a-timestamp".to_string())),
                    ..Default::default()
                },
            )
            .is_err());
            assert!(update_item(
                conn,
                "hash-ok",
                UpdateItemInput {
                    last_opened_at: Some(Some("2026-13-45T00:00:00Z".to_string())),
                    ..Default::default()
                },
            )
            .is_err());
            // Accept valid YYYY-MM-DD and normalize
            let updated = update_item(
                conn,
                "hash-ok",
                UpdateItemInput {
                    last_opened_at: Some(Some("2026-05-10".to_string())),
                    ..Default::default()
                },
            )?
            .unwrap();
            assert_eq!(
                updated.last_opened_at.as_deref(),
                Some("2026-05-10T12:00:00.000Z")
            );

            // Insert 501 additional items so Some(0) and Some(-1) prove clamping to 500
            for idx in 0..501 {
                let id = format!("lim-{idx:04}");
                conn.execute(
                    "INSERT INTO items (id, title, file_path, file_format)
                     VALUES (?1, ?2, ?3, 'pdf')",
                    params![id, format!("Item {idx}"), format!("books/{id}.pdf")],
                )
                .map_err(|e| AppError::from_sqlite("insert", e))?;
            }
            Ok(())
        })
        .unwrap();

        pool.with_read(|conn| {
            let zero_limit = query_list_items_with_parts(
                conn,
                build_filter_sql(&ItemFilter::default())?,
                None,
                false,
                Some(0),
            )?;
            assert_eq!(zero_limit.len(), 500);

            let neg_limit = query_list_items_with_parts(
                conn,
                build_filter_sql(&ItemFilter::default())?,
                None,
                false,
                Some(-1),
            )?;
            assert_eq!(neg_limit.len(), 500);

            let no_limit = query_list_items_with_parts(
                conn,
                build_filter_sql(&ItemFilter::default())?,
                None,
                false,
                None,
            )?;
            assert_eq!(no_limit.len(), 502);
            Ok(())
        })
        .unwrap();
    }
}
