use crate::db::dto::{
    BookContentSearchHit, BookContentSearchResponse, BookIndexStatus, BookIndexSummary,
    ReplaceBookContentInput, UnindexedBookCandidate,
};
use crate::db::repos::{
    clean_book_content_text, clean_bounded_text, validate_book_index_status, validate_file_format,
    validate_item_type, MAX_BOOK_CONTENT_SECTIONS, MAX_BOOK_CONTENT_SECTION_CHARS,
    MAX_BOOK_CONTENT_TOTAL_BYTES,
};
use crate::error::AppError;
use crate::time;
use crate::validation::{clamp_limit, sanitize_fts_query, validate_item_id};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::HashSet;

pub struct PreparedBookContentIndex {
    pub item_id: String,
    pub final_status: String,
    pub section_count: i64,
    pub word_count: i64,
    pub error_message: String,
    pub cleaned_sections: Vec<(i64, String, String)>,
}

pub fn prepare_book_content_index(
    input: ReplaceBookContentInput,
) -> Result<PreparedBookContentIndex, AppError> {
    validate_item_id(&input.item_id).map_err(AppError::validation)?;
    let requested_status =
        validate_book_index_status(input.status.as_deref().unwrap_or("indexed"))?.to_string();
    if input.sections.len() > MAX_BOOK_CONTENT_SECTIONS {
        return Err(AppError::validation(format!(
            "El libro supera el límite máximo de secciones indexables ({MAX_BOOK_CONTENT_SECTIONS})."
        )));
    }

    let error_message =
        clean_bounded_text(input.error_message.as_deref().unwrap_or("").trim(), 512);

    let mut seen_pages: HashSet<i64> = HashSet::with_capacity(input.sections.len());
    let mut cleaned_sections: Vec<(i64, String, String)> = Vec::with_capacity(input.sections.len());
    let mut total_bytes: usize = 0;
    let mut word_count: i64 = 0;

    if requested_status != "error" && requested_status != "pending" {
        for sec in input.sections {
            if sec.page_number <= 0 || !seen_pages.insert(sec.page_number) {
                continue;
            }
            let title_raw = sec.section_title.unwrap_or_default();
            let title = clean_book_content_text(title_raw.trim(), 256)
                .trim()
                .to_string();
            let cleaned_body =
                clean_book_content_text(&sec.content, MAX_BOOK_CONTENT_SECTION_CHARS);
            let body = cleaned_body.trim();
            if body.is_empty() {
                continue;
            }
            let section_bytes = title.len() + body.len();
            if total_bytes.saturating_add(section_bytes) > MAX_BOOK_CONTENT_TOTAL_BYTES {
                break;
            }
            total_bytes += section_bytes;
            word_count += body.split_whitespace().count() as i64;
            cleaned_sections.push((sec.page_number, title, body.to_string()));
        }
    }

    let final_status = if requested_status == "indexed" && cleaned_sections.is_empty() {
        "empty".to_string()
    } else {
        requested_status
    };
    let section_count = cleaned_sections.len() as i64;

    Ok(PreparedBookContentIndex {
        item_id: input.item_id,
        final_status,
        section_count,
        word_count,
        error_message,
        cleaned_sections,
    })
}

pub fn apply_prepared_book_content_index(
    tx: &Transaction<'_>,
    prepared: PreparedBookContentIndex,
) -> Result<BookIndexStatus, AppError> {
    let item_exists: bool = {
        let mut stmt = tx
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE id = ?1)")
            .map_err(|err| AppError::from_sqlite("Error verificando libro", err))?;
        stmt.query_row(params![&prepared.item_id], |r| r.get::<_, i64>(0))
            .map(|v| v != 0)
            .map_err(|err| AppError::from_sqlite("Error verificando libro", err))?
    };
    if !item_exists {
        return Err(AppError::not_found(
            "El recurso ya no existe en la biblioteca.",
        ));
    }

    tx.prepare_cached("DELETE FROM book_content_sections WHERE item_id = ?1")
        .map_err(|err| AppError::from_sqlite("Error preparando limpieza de secciones", err))?
        .execute(params![&prepared.item_id])
        .map_err(|err| AppError::from_sqlite("Error limpiando secciones anteriores", err))?;

    if !prepared.cleaned_sections.is_empty() {
        let mut stmt_insert = tx
            .prepare_cached(
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content)
                 VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando inserción de secciones", err))?;
        for (page_number, section_title, content) in &prepared.cleaned_sections {
            stmt_insert
                .execute(params![
                    &prepared.item_id,
                    page_number,
                    section_title,
                    content
                ])
                .map_err(|err| AppError::from_sqlite("Error guardando sección indexada", err))?;
        }
    }

    let indexed_at = time::utc_now_iso();
    tx.prepare_cached(
        "INSERT INTO book_index_status (
            item_id, status, section_count, word_count, error_message, indexed_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(item_id) DO UPDATE SET
            status = excluded.status,
            section_count = excluded.section_count,
            word_count = excluded.word_count,
            error_message = excluded.error_message,
            indexed_at = excluded.indexed_at",
    )
    .map_err(|err| AppError::from_sqlite("Error preparando estado de indexación", err))?
    .execute(params![
        &prepared.item_id,
        &prepared.final_status,
        prepared.section_count,
        prepared.word_count,
        &prepared.error_message,
        &indexed_at
    ])
    .map_err(|err| AppError::from_sqlite("Error actualizando estado de indexación", err))?;

    Ok(BookIndexStatus {
        item_id: prepared.item_id,
        status: prepared.final_status,
        section_count: prepared.section_count,
        word_count: prepared.word_count,
        error_message: prepared.error_message,
        indexed_at,
    })
}

/// Single-pass FTS5 content search: uses one `WITH matched AS MATERIALIZED (...)` scan
/// to return totals + paginated hits (even when `offset >= total_hits`).
pub fn search_book_content_fts(
    tx: &Transaction<'_>,
    query: &str,
    item_id: Option<&str>,
    file_format: Option<&str>,
    item_type: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<BookContentSearchResponse, AppError> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(BookContentSearchResponse {
            hits: Vec::new(),
            total_hits: 0,
            matched_books: 0,
        });
    }

    let filter_item_id = match item_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(iid) => {
            validate_item_id(iid).map_err(AppError::validation)?;
            Some(iid.to_string())
        }
        None => None,
    };
    let filter_format = match file_format.map(str::trim).filter(|s| !s.is_empty()) {
        Some(fmt) => Some(validate_file_format(fmt)?.to_string()),
        None => None,
    };
    let filter_type = match item_type.map(str::trim).filter(|s| !s.is_empty()) {
        Some(t) => Some(validate_item_type(t)?.to_string()),
        None => None,
    };

    let safe_limit = clamp_limit(limit, 50, 200);
    let safe_offset = offset.unwrap_or(0).clamp(0, 10_000);

    let mut stmt = tx
        .prepare_cached(
            "WITH matched AS MATERIALIZED (
                SELECT
                    s.id AS section_id,
                    s.item_id,
                    i.title,
                    i.author,
                    i.type,
                    i.file_format,
                    i.file_path,
                    i.cover_path,
                    s.page_number,
                    s.section_title,
                    snippet(book_content_fts, -1, char(57344), char(57345), '…', 28) AS snippet_text,
                    bm25(book_content_fts, 2.0, 1.0) AS rank
                FROM book_content_fts
                INNER JOIN book_content_sections s ON s.id = book_content_fts.rowid
                INNER JOIN items i ON i.id = s.item_id
                WHERE book_content_fts MATCH ?1
                  AND (?2 IS NULL OR s.item_id = ?2)
                  AND (?3 IS NULL OR i.file_format = ?3)
                  AND (?4 IS NULL OR i.type = ?4)
            ),
            totals AS (
                SELECT COUNT(*) AS total_matches, COUNT(DISTINCT item_id) AS total_books
                FROM matched
            ),
            paged AS (
                SELECT *
                FROM matched
                ORDER BY rank ASC, title ASC, page_number ASC
                LIMIT ?5 OFFSET ?6
            )
            SELECT
                t.total_matches,
                t.total_books,
                p.section_id,
                p.item_id,
                p.title,
                p.author,
                p.type,
                p.file_format,
                p.file_path,
                p.cover_path,
                p.page_number,
                p.section_title,
                p.snippet_text,
                p.rank
            FROM totals t
            LEFT JOIN paged p ON 1 = 1",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando búsqueda full-text", err))?;

    let mut total_hits: i64 = 0;
    let mut matched_books: i64 = 0;
    let mut hits = Vec::new();

    let mut rows = stmt
        .query(params![
            match_expr,
            filter_item_id,
            filter_format,
            filter_type,
            safe_limit,
            safe_offset
        ])
        .map_err(|err| AppError::from_sqlite("Error ejecutando búsqueda full-text", err))?;

    while let Some(r) = rows
        .next()
        .map_err(|err| AppError::from_sqlite("Error leyendo coincidencia full-text", err))?
    {
        total_hits = r.get(0).map_err(|err| {
            AppError::from_sqlite("Error leyendo total de coincidencias full-text", err)
        })?;
        matched_books = r.get(1).map_err(|err| {
            AppError::from_sqlite("Error leyendo total de libros coincidentes", err)
        })?;
        let section_id: Option<i64> = r
            .get(2)
            .map_err(|err| AppError::from_sqlite("Error leyendo sección coincidente", err))?;
        if let Some(sec_id) = section_id {
            hits.push(BookContentSearchHit {
                section_id: sec_id,
                item_id: r.get(3).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_title: r.get(4).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_author: r.get(5).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_type: r.get(6).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_file_format: r.get(7).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_file_path: r.get(8).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_cover_path: r.get(9).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                page_number: r.get(10).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                section_title: r.get(11).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                snippet: r.get(12).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                rank: r.get(13).map_err(|e| AppError::from_sqlite("FTS row", e))?,
            });
        }
    }

    Ok(BookContentSearchResponse {
        hits,
        total_hits,
        matched_books,
    })
}

pub fn get_book_index_summary(tx: &Transaction<'_>) -> Result<BookIndexSummary, AppError> {
    let (total_local_books, indexed_books, empty_books, error_books, pending_books): (
        i64,
        i64,
        i64,
        i64,
        i64,
    ) = {
        let mut stmt = tx
            .prepare_cached(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN bis.status = 'indexed' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN bis.status = 'empty' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN bis.status = 'error' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN bis.status IS NULL OR bis.status = 'pending' THEN 1 ELSE 0 END), 0)
                 FROM items i
                 LEFT JOIN book_index_status bis ON bis.item_id = i.id
                 WHERE i.file_path GLOB 'books/*'",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando resumen de índice", err))?;
        stmt.query_row([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .map_err(|err| AppError::from_sqlite("Error consultando resumen de índice", err))?
    };

    let (indexed_sample_books, total_sections, total_words): (i64, i64, i64) = {
        let mut stmt = tx
            .prepare_cached(
                "SELECT
                    COALESCE(SUM(CASE WHEN i.file_path GLOB 'sample/*' AND bis.status = 'indexed' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(bis.section_count), 0),
                    COALESCE(SUM(bis.word_count), 0)
                 FROM book_index_status bis
                 INNER JOIN items i ON i.id = bis.item_id",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando métricas de índice", err))?;
        stmt.query_row([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|err| AppError::from_sqlite("Error consultando métricas de índice", err))?
    };

    Ok(BookIndexSummary {
        total_local_books,
        indexed_books,
        empty_books,
        error_books,
        pending_books,
        indexed_sample_books,
        total_sections,
        total_words,
    })
}

pub fn get_item_index_status(
    conn: &Connection,
    item_id: &str,
) -> Result<Option<BookIndexStatus>, AppError> {
    validate_item_id(item_id).map_err(AppError::validation)?;
    let mut stmt = conn
        .prepare_cached(
            "SELECT item_id, status, section_count, word_count, error_message, indexed_at
             FROM book_index_status
             WHERE item_id = ?1
             LIMIT 1",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando estado de indexación", err))?;
    stmt.query_row(params![item_id], |r| {
        Ok(BookIndexStatus {
            item_id: r.get(0)?,
            status: r.get(1)?,
            section_count: r.get(2)?,
            word_count: r.get(3)?,
            error_message: r.get(4)?,
            indexed_at: r.get(5)?,
        })
    })
    .optional()
    .map_err(|err| AppError::from_sqlite("Error consultando estado de indexación", err))
}

pub fn list_unindexed_local_books(
    conn: &Connection,
    include_errors: bool,
    include_all: bool,
    limit: Option<i64>,
) -> Result<Vec<UnindexedBookCandidate>, AppError> {
    let safe_limit = clamp_limit(limit, 500, 2_000);
    let where_clause = if include_all {
        "i.file_path GLOB 'books/*'"
    } else if include_errors {
        "i.file_path GLOB 'books/*' AND (bis.item_id IS NULL OR bis.status IN ('pending', 'error'))"
    } else {
        "i.file_path GLOB 'books/*' AND (bis.item_id IS NULL OR bis.status = 'pending')"
    };
    let sql = format!(
        "SELECT i.id, i.title, i.file_path, i.file_format, i.file_size
         FROM items i
         LEFT JOIN book_index_status bis ON bis.item_id = i.id
         WHERE {where_clause}
         ORDER BY COALESCE(i.last_opened_at, i.created_at) DESC
         LIMIT ?1"
    );
    let mut stmt = conn
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error listando libros pendientes", err))?;
    let rows = stmt
        .query_map(params![safe_limit], |r| {
            Ok(UnindexedBookCandidate {
                id: r.get(0)?,
                title: r.get(1)?,
                file_path: r.get(2)?,
                file_format: r.get(3)?,
                file_size: r.get(4)?,
            })
        })
        .map_err(|err| AppError::from_sqlite("Error consultando libros pendientes", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo libros pendientes", err))?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::dto::BookContentSectionInput;
    use crate::db::DbPool;

    #[test]
    fn single_pass_fts_returns_exact_counts_even_past_offset() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, type, file_path, file_format)
                 VALUES ('b1', 'Sistemas', 'A', 'book', 'books/b1.pdf', 'pdf'),
                        ('b2', 'Diseño', 'B', 'paper', 'books/b2.epub', 'epub')",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        pool.with_write_tx(|tx| {
            apply_prepared_book_content_index(
                tx,
                prepare_book_content_index(ReplaceBookContentInput {
                    item_id: "b1".to_string(),
                    sections: vec![
                        BookContentSectionInput {
                            page_number: 1,
                            section_title: Some("Intro".to_string()),
                            content: "epistemologia aplicada al sistema".to_string(),
                        },
                        BookContentSectionInput {
                            page_number: 2,
                            section_title: Some("Cap 2".to_string()),
                            content: "otra vez epistemologia distribuida".to_string(),
                        },
                    ],
                    status: Some("indexed".to_string()),
                    error_message: None,
                })?,
            )?;
            apply_prepared_book_content_index(
                tx,
                prepare_book_content_index(ReplaceBookContentInput {
                    item_id: "b2".to_string(),
                    sections: vec![BookContentSectionInput {
                        page_number: 1,
                        section_title: Some("Prefacio".to_string()),
                        content: "epistemologia computacional".to_string(),
                    }],
                    status: Some("indexed".to_string()),
                    error_message: None,
                })?,
            )?;
            Ok(())
        })
        .unwrap();

        pool.with_read_tx(|tx| {
            let page1 =
                search_book_content_fts(tx, "epistemologia", None, None, None, Some(2), Some(0))?;
            assert_eq!(page1.total_hits, 3);
            assert_eq!(page1.matched_books, 2);
            assert_eq!(page1.hits.len(), 2);

            let past_end =
                search_book_content_fts(tx, "epistemologia", None, None, None, Some(10), Some(10))?;
            assert_eq!(past_end.total_hits, 3);
            assert_eq!(past_end.matched_books, 2);
            assert!(past_end.hits.is_empty());

            let filtered = search_book_content_fts(
                tx,
                "epistemologia",
                None,
                Some("epub"),
                Some("paper"),
                Some(10),
                Some(0),
            )?;
            assert_eq!(filtered.total_hits, 1);
            assert_eq!(filtered.matched_books, 1);
            assert_eq!(filtered.hits[0].item_id, "b2");
            Ok(())
        })
        .unwrap();
    }
}
