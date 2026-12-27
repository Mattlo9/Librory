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
use crate::validation::{clamp_limit, sanitize_fts_query, validate_item_id, MAX_FTS_TOKENS};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::HashSet;
#[cfg(test)]
#[cfg(test)]
use std::io::Read;

pub const ZSTD_BOOK_TEXT_LEVEL: i32 = 3;

pub struct PreparedSectionEntry {
    pub page_number: i64,
    pub section_title: String,
    pub plaintext: String,
    pub content_zstd: Vec<u8>,
}

pub struct PreparedBookContentIndex {
    pub item_id: String,
    pub final_status: String,
    pub section_count: i64,
    pub word_count: i64,
    pub error_message: String,
    pub cleaned_sections: Vec<PreparedSectionEntry>,
}

pub fn new_section_compressor() -> Result<zstd::bulk::Compressor<'static>, AppError> {
    zstd::bulk::Compressor::new(ZSTD_BOOK_TEXT_LEVEL)
        .map_err(|_| AppError::database("Error inicializando compresor de secciones."))
}

pub fn compress_section_text_with(
    compressor: &mut zstd::bulk::Compressor<'_>,
    text: &str,
) -> Result<Vec<u8>, AppError> {
    compressor
        .compress(text.as_bytes())
        .map_err(|_| AppError::database("Error comprimiendo contenido del libro."))
}

#[cfg(test)]
pub fn compress_section_text(text: &str) -> Result<Vec<u8>, AppError> {
    let mut compressor = new_section_compressor()?;
    compress_section_text_with(&mut compressor, text)
}

pub fn new_section_decompressor() -> Result<zstd::bulk::Decompressor<'static>, AppError> {
    zstd::bulk::Decompressor::new()
        .map_err(|_| AppError::database("Error inicializando descompresor de secciones."))
}

const MAX_DECOMPRESSED_SECTION_BYTES: usize = MAX_BOOK_CONTENT_SECTION_CHARS * 4 + 1;

pub fn decompress_section_text_into<'a>(
    decompressor: &mut zstd::bulk::Decompressor<'_>,
    compressed: &[u8],
    scratch_buf: &'a mut Vec<u8>,
) -> Result<&'a str, AppError> {
    if scratch_buf.len() < MAX_DECOMPRESSED_SECTION_BYTES {
        scratch_buf.resize(MAX_DECOMPRESSED_SECTION_BYTES, 0);
    }
    let written = decompressor
        .decompress_to_buffer(
            compressed,
            &mut scratch_buf[..MAX_DECOMPRESSED_SECTION_BYTES],
        )
        .map_err(|_| AppError::database("Error descomprimiendo sección del libro."))?;
    if written >= MAX_DECOMPRESSED_SECTION_BYTES {
        return Err(AppError::database(
            "La sección descomprimida excede el tamaño máximo permitido.",
        ));
    }
    std::str::from_utf8(&scratch_buf[..written])
        .map_err(|_| AppError::database("La sección descomprimida contiene UTF-8 inválido."))
}

#[cfg(test)]
pub fn decompress_section_text(compressed: &[u8]) -> Result<String, AppError> {
    let decoder = zstd::stream::read::Decoder::new(compressed)
        .map_err(|_| AppError::database("Error inicializando descompresión de sección."))?;
    let mut out = Vec::with_capacity(compressed.len().saturating_mul(3).min(65_536));
    decoder
        .take(MAX_DECOMPRESSED_SECTION_BYTES as u64)
        .read_to_end(&mut out)
        .map_err(|_| AppError::database("Error descomprimiendo sección del libro."))?;
    if out.len() >= MAX_DECOMPRESSED_SECTION_BYTES {
        return Err(AppError::database(
            "La sección descomprimida excede el tamaño máximo permitido.",
        ));
    }
    String::from_utf8(out)
        .map_err(|_| AppError::database("La sección descomprimida contiene UTF-8 inválido."))
}

fn fold_latin_diacritic(ch: char) -> char {
    match ch {
        'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' | 'Á' | 'À' | 'Ä' | 'Â' | 'Ã' | 'Å' => 'a',
        'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
        'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
        'ó' | 'ò' | 'ö' | 'ô' | 'õ' | 'ø' | 'Ó' | 'Ò' | 'Ö' | 'Ô' | 'Õ' | 'Ø' => 'o',
        'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
        'ñ' | 'Ñ' => 'n',
        'ç' | 'Ç' => 'c',
        'ý' | 'ÿ' | 'Ý' | 'Ÿ' => 'y',
        _ => ch.to_lowercase().next().unwrap_or(ch),
    }
}

fn tokenize_folded_query(raw_query: &str) -> Vec<Vec<char>> {
    raw_query
        .split_whitespace()
        .filter_map(|tok| {
            let folded: Vec<char> = tok
                .chars()
                .filter(|c| c.is_alphanumeric())
                .map(fold_latin_diacritic)
                .collect();
            if folded.is_empty() {
                None
            } else {
                Some(folded)
            }
        })
        .take(MAX_FTS_TOKENS)
        .collect()
}

fn snap_char_boundary_forward(s: &str, mut byte_idx: usize) -> usize {
    if byte_idx >= s.len() {
        return s.len();
    }
    while byte_idx < s.len() && !s.is_char_boundary(byte_idx) {
        byte_idx += 1;
    }
    byte_idx
}

fn snap_char_boundary_backward(s: &str, mut byte_idx: usize) -> usize {
    byte_idx = byte_idx.min(s.len());
    while byte_idx > 0 && !s.is_char_boundary(byte_idx) {
        byte_idx -= 1;
    }
    byte_idx
}

#[derive(Default)]
struct SnippetScratch {
    word_buf: Vec<(char, usize, usize)>,
    match_spans: Vec<(usize, usize)>,
}

impl SnippetScratch {
    fn new() -> Self {
        Self {
            word_buf: Vec::with_capacity(64),
            match_spans: Vec::with_capacity(16),
        }
    }
}

fn build_highlighted_snippet_with_scratch(
    plaintext: &str,
    query_tokens: &[Vec<char>],
    max_window_chars: usize,
    scratch: &mut SnippetScratch,
) -> String {
    let trimmed = plaintext.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let target_chars = max_window_chars.max(60);
    scratch.word_buf.clear();
    scratch.match_spans.clear();

    let mut early_window: Option<(usize, usize)> = None;
    if !query_tokens.is_empty() {
        let flush_word = |word_buf: &[(char, usize, usize)],
                          match_spans: &mut Vec<(usize, usize)>,
                          early_win: &mut Option<(usize, usize)>| {
            if word_buf.is_empty() {
                return;
            }
            let matched = query_tokens.iter().any(|token| {
                token.len() <= word_buf.len()
                    && token.iter().enumerate().all(|(k, &tc)| word_buf[k].0 == tc)
            });
            if matched {
                let first_start = word_buf[0].1;
                let first_end = word_buf[word_buf.len() - 1].2;
                match_spans.push((first_start, first_end));
                if early_win.is_none() {
                    let pre_bytes = trimmed[..first_start]
                        .char_indices()
                        .rev()
                        .nth(target_chars / 3)
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    let post_limit = snap_char_boundary_forward(
                        trimmed,
                        trimmed[pre_bytes..]
                            .char_indices()
                            .nth(target_chars)
                            .map(|(rel, _)| pre_bytes + rel)
                            .unwrap_or(trimmed.len()),
                    );
                    let adjusted_end = post_limit.max(first_end).min(trimmed.len());
                    *early_win = Some((pre_bytes, adjusted_end));
                }
            }
        };

        let mut in_word = false;
        for (byte_idx, ch) in trimmed.char_indices() {
            let byte_end = byte_idx + ch.len_utf8();
            if ('\u{0300}'..='\u{036F}').contains(&ch) {
                if in_word {
                    if let Some(last) = scratch.word_buf.last_mut() {
                        last.2 = byte_end;
                    }
                }
                continue;
            }
            let fc = fold_latin_diacritic(ch);
            if fc.is_alphanumeric() {
                if !in_word {
                    if let Some((_, win_end)) = early_window {
                        if byte_idx >= win_end {
                            break;
                        }
                    }
                    scratch.word_buf.clear();
                    in_word = true;
                }
                scratch.word_buf.push((fc, byte_idx, byte_end));
            } else if in_word {
                flush_word(
                    &scratch.word_buf,
                    &mut scratch.match_spans,
                    &mut early_window,
                );
                in_word = false;
                if let Some((_, win_end)) = early_window {
                    if byte_idx >= win_end {
                        break;
                    }
                }
            } else if let Some((_, win_end)) = early_window {
                if byte_idx >= win_end {
                    break;
                }
            }
        }
        if in_word {
            flush_word(
                &scratch.word_buf,
                &mut scratch.match_spans,
                &mut early_window,
            );
        }
    }

    let (raw_win_start, raw_win_end) = if let Some(win) = early_window {
        win
    } else {
        let end_idx = trimmed
            .char_indices()
            .nth(target_chars)
            .map(|(idx, _)| idx)
            .unwrap_or(trimmed.len());
        (0, end_idx)
    };

    let mut win_start = snap_char_boundary_backward(trimmed, raw_win_start);
    if win_start > 0 {
        if let Some(ws_rel) = trimmed[win_start..].find(char::is_whitespace) {
            if ws_rel < 24 {
                let next = snap_char_boundary_forward(trimmed, win_start + ws_rel + 1);
                if next < raw_win_end {
                    win_start = next;
                }
            }
        }
    }

    let mut win_end = snap_char_boundary_forward(trimmed, raw_win_end);
    if win_end < trimmed.len() {
        let tail_slice = &trimmed[win_start..win_end];
        if let Some(last_ws) = tail_slice.rfind(char::is_whitespace) {
            let min_keep = scratch
                .match_spans
                .first()
                .map(|(_, e)| *e)
                .unwrap_or(win_start);
            if win_start + last_ws >= min_keep && last_ws > 16 {
                win_end = win_start + last_ws;
            }
        }
    }

    let mut out = String::with_capacity(win_end.saturating_sub(win_start) + 32);
    if win_start > 0 {
        out.push('…');
    }

    let mut cursor = win_start;
    for &(s, e) in &scratch.match_spans {
        if e <= win_start || s >= win_end {
            continue;
        }
        let clipped_s = s.max(win_start);
        let clipped_e = e.min(win_end);
        if clipped_s >= clipped_e || clipped_s < cursor {
            continue;
        }
        out.push_str(&trimmed[cursor..clipped_s]);
        out.push('\u{E000}');
        out.push_str(&trimmed[clipped_s..clipped_e]);
        out.push('\u{E001}');
        cursor = clipped_e;
    }
    if cursor < win_end {
        out.push_str(&trimmed[cursor..win_end]);
    }
    if win_end < trimmed.len() {
        out.push('…');
    }
    out
}

/// Builds a concise, accent-insensitive snippet wrapping matched tokens in
/// `\u{E000}...\u{E001}` markers (matching SQLite's `snippet()` highlight format).
#[cfg(test)]
pub fn build_highlighted_snippet(
    plaintext: &str,
    raw_query: &str,
    max_window_chars: usize,
) -> String {
    let query_tokens = tokenize_folded_query(raw_query);
    let mut scratch = SnippetScratch::new();
    build_highlighted_snippet_with_scratch(plaintext, &query_tokens, max_window_chars, &mut scratch)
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
    let mut cleaned_sections: Vec<PreparedSectionEntry> = Vec::with_capacity(input.sections.len());
    let mut total_bytes: usize = 0;
    let mut word_count: i64 = 0;

    if requested_status != "error" && requested_status != "pending" {
        let mut compressor = new_section_compressor()?;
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
            let content_zstd = compress_section_text_with(&mut compressor, body)?;
            total_bytes += section_bytes;
            word_count += body.split_whitespace().count() as i64;
            cleaned_sections.push(PreparedSectionEntry {
                page_number: sec.page_number,
                section_title: title,
                plaintext: body.to_string(),
                content_zstd,
            });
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
                "INSERT INTO book_content_sections (item_id, page_number, section_title, content, content_zstd)
                 VALUES (?1, ?2, ?3, '', ?4)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando inserción de secciones", err))?;
        let mut stmt_fts = tx
            .prepare_cached(
                "INSERT INTO book_content_fts (rowid, section_title, content)
                 VALUES (?1, ?2, ?3)",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando inserción FTS5", err))?;

        for sec in &prepared.cleaned_sections {
            stmt_insert
                .execute(params![
                    &prepared.item_id,
                    sec.page_number,
                    &sec.section_title,
                    &sec.content_zstd
                ])
                .map_err(|err| AppError::from_sqlite("Error guardando sección indexada", err))?;
            let rowid = tx.last_insert_rowid();
            stmt_fts
                .execute(params![rowid, &sec.section_title, &sec.plaintext])
                .map_err(|err| AppError::from_sqlite("Error indexando texto FTS5", err))?;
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

pub struct RawBookContentSearchRow {
    pub section_id: i64,
    pub item_id: String,
    pub item_title: String,
    pub item_author: String,
    pub item_type: String,
    pub item_file_format: String,
    pub item_file_path: String,
    pub item_cover_path: Option<String>,
    pub item_cover_preset: Option<String>,
    pub page_number: i64,
    pub section_title: String,
    pub legacy_content: String,
    pub content_zstd: Option<Vec<u8>>,
    pub rank: f64,
}

pub struct RawBookContentSearchBatch {
    pub query: String,
    pub total_hits: i64,
    pub matched_books: i64,
    pub rows: Vec<RawBookContentSearchRow>,
}

/// Phase 1 (DB read only): executes a slim `WITH matched AS MATERIALIZED (section_id, item_id, rank)`
/// FTS5 scan and joins item/section metadata ONLY on the paginated slice, so the `ReaderPool`
/// connection can be released before CPU-heavy zstd decompression and snippet generation.
pub fn fetch_book_content_search_rows(
    tx: &Transaction<'_>,
    query: &str,
    item_id: Option<&str>,
    file_format: Option<&str>,
    item_type: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<RawBookContentSearchBatch, AppError> {
    let match_expr = sanitize_fts_query(query);
    if match_expr.is_empty() {
        return Ok(RawBookContentSearchBatch {
            query: String::new(),
            total_hits: 0,
            matched_books: 0,
            rows: Vec::new(),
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
                SELECT
                    m.section_id,
                    m.item_id,
                    i.title,
                    i.author,
                    i.type,
                    i.file_format,
                    i.file_path,
                    i.cover_path,
                    i.cover_preset,
                    s.page_number,
                    s.section_title,
                    s.content AS legacy_content,
                    s.content_zstd,
                    m.rank
                FROM matched m
                INNER JOIN book_content_sections s ON s.id = m.section_id
                INNER JOIN items i ON i.id = m.item_id
                ORDER BY m.rank ASC, i.title ASC, s.page_number ASC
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
                p.cover_preset,
                p.page_number,
                p.section_title,
                p.legacy_content,
                p.content_zstd,
                p.rank
            FROM totals t
            LEFT JOIN paged p ON 1 = 1",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando búsqueda full-text", err))?;

    let mut total_hits: i64 = 0;
    let mut matched_books: i64 = 0;
    let mut raw_rows = Vec::new();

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
            raw_rows.push(RawBookContentSearchRow {
                section_id: sec_id,
                item_id: r.get(3).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_title: r.get(4).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_author: r.get(5).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_type: r.get(6).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_file_format: r.get(7).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_file_path: r.get(8).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_cover_path: r.get(9).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                item_cover_preset: r.get(10).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                page_number: r.get(11).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                section_title: r.get(12).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                legacy_content: r.get(13).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                content_zstd: r.get(14).map_err(|e| AppError::from_sqlite("FTS row", e))?,
                rank: r.get(15).map_err(|e| AppError::from_sqlite("FTS row", e))?,
            });
        }
    }

    Ok(RawBookContentSearchBatch {
        query: query.to_string(),
        total_hits,
        matched_books,
        rows: raw_rows,
    })
}

/// Phase 2 (CPU only, runs AFTER releasing the SQLite `ReaderPool` connection):
/// reuses ONE `zstd::bulk::Decompressor`, ONE decompression buffer, and ONE `SnippetScratch`.
pub fn materialize_book_content_search_response(
    batch: RawBookContentSearchBatch,
) -> Result<BookContentSearchResponse, AppError> {
    if batch.rows.is_empty() {
        return Ok(BookContentSearchResponse {
            hits: Vec::new(),
            total_hits: batch.total_hits,
            matched_books: batch.matched_books,
        });
    }

    let query_tokens = tokenize_folded_query(&batch.query);
    let mut decompressor: Option<zstd::bulk::Decompressor<'static>> = None;
    let mut decompress_buf: Vec<u8> = Vec::new();
    let mut scratch = SnippetScratch::new();
    let mut hits = Vec::with_capacity(batch.rows.len());

    for row in batch.rows {
        let snippet = match row.content_zstd {
            Some(ref blob) if !blob.is_empty() => {
                let dec = match decompressor.as_mut() {
                    Some(d) => d,
                    None => decompressor.insert(new_section_decompressor()?),
                };
                let plaintext = decompress_section_text_into(dec, blob, &mut decompress_buf)?;
                build_highlighted_snippet_with_scratch(plaintext, &query_tokens, 220, &mut scratch)
            }
            _ => build_highlighted_snippet_with_scratch(
                &row.legacy_content,
                &query_tokens,
                220,
                &mut scratch,
            ),
        };

        hits.push(BookContentSearchHit {
            section_id: row.section_id,
            item_id: row.item_id,
            item_title: row.item_title,
            item_author: row.item_author,
            item_type: row.item_type,
            item_file_format: row.item_file_format,
            item_file_path: row.item_file_path,
            item_cover_path: row.item_cover_path,
            item_cover_preset: row.item_cover_preset,
            page_number: row.page_number,
            section_title: row.section_title,
            snippet,
            rank: row.rank,
        });
    }

    Ok(BookContentSearchResponse {
        hits,
        total_hits: batch.total_hits,
        matched_books: batch.matched_books,
    })
}

/// Convenience wrapper combining DB fetch and snippet materialization (used by tests).
#[cfg(test)]
pub fn search_book_content_fts(
    tx: &Transaction<'_>,
    query: &str,
    item_id: Option<&str>,
    file_format: Option<&str>,
    item_type: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<BookContentSearchResponse, AppError> {
    let batch =
        fetch_book_content_search_rows(tx, query, item_id, file_format, item_type, limit, offset)?;
    materialize_book_content_search_response(batch)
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
    fn single_pass_fts_zstd_and_accent_snippets_work_end_to_end() {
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

        let long_prose = format!(
            "{} La epistemología aplicada al sistema distribuido permite razonar sin ambigüedad. {}",
            "Contexto previo irrelevante para verificar ventana centrada en el hallazgo. ".repeat(5),
            "Continuación posterior del párrafo indexado.".repeat(3)
        );

        pool.with_write_tx(|tx| {
            apply_prepared_book_content_index(
                tx,
                prepare_book_content_index(ReplaceBookContentInput {
                    item_id: "b1".to_string(),
                    sections: vec![
                        BookContentSectionInput {
                            page_number: 1,
                            section_title: Some("Intro".to_string()),
                            content: long_prose.clone(),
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
            // Confirm raw content column is empty while compressed zstd blob is stored
            let (raw_len, zstd_len): (i64, i64) = tx
                .query_row(
                    "SELECT length(content), length(content_zstd)
                     FROM book_content_sections WHERE item_id = 'b1' AND page_number = 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!(raw_len, 0);
            assert!(zstd_len > 0);
            assert!((zstd_len as usize) < long_prose.len());

            let page1 =
                search_book_content_fts(tx, "epistemologia", None, None, None, Some(2), Some(0))?;
            assert_eq!(page1.total_hits, 3);
            assert_eq!(page1.matched_books, 2);
            assert_eq!(page1.hits.len(), 2);
            assert!(
                page1
                    .hits
                    .iter()
                    .any(|h| h.snippet.contains('\u{E000}') && h.snippet.contains('\u{E001}')),
                "expected Rust snippet markers on match"
            );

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

        // Cascade delete must clear contentless_delete=1 FTS entries cleanly
        pool.with_write(|conn| {
            conn.execute("DELETE FROM items WHERE id = 'b1'", []).unwrap();
            conn.execute(
                "INSERT INTO book_content_fts(book_content_fts) VALUES('integrity-check')",
                [],
            )
            .unwrap();
            let remaining: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM book_content_fts WHERE book_content_fts MATCH '\"epistemologia\"*'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(remaining, 1);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn streaming_snippet_handles_combining_marks_and_window_clipping() {
        let text = format!(
            "{} La e\u{0301}pistemologi\u{0301}a y epistemologia aplicada importan. {}",
            "preambulo ".repeat(20),
            "cola ".repeat(20)
        );
        let snippet = build_highlighted_snippet(&text, "epistemologia", 120);
        assert!(snippet.starts_with('…'));
        assert!(snippet.ends_with('…'));
        assert!(snippet.contains("\u{E000}e\u{0301}pistemologi\u{0301}a\u{E001}"));
        assert!(snippet.contains("\u{E000}epistemologia\u{E001}"));

        // Verify reused decompressor roundtrip and bomb guard
        let compressed = compress_section_text("texto comprimido de prueba").unwrap();
        let mut dec = new_section_decompressor().unwrap();
        let mut buf = Vec::new();
        assert_eq!(
            decompress_section_text_into(&mut dec, &compressed, &mut buf).unwrap(),
            "texto comprimido de prueba"
        );
        assert_eq!(
            decompress_section_text(&compressed).unwrap(),
            "texto comprimido de prueba"
        );
    }
}
