pub mod book_content;
pub mod bookmarks;
pub mod flashcards;
pub mod highlights;
pub mod items;
pub mod notes;
pub mod seed;
pub mod shelves;
pub mod stats;
pub mod study;
pub mod tags;

use crate::db::dto::{
    Bookmark, BookmarkWithItem, Flashcard, FlashcardWithItem, Highlight, HighlightWithItem,
    LibraryItem, NoteMetaWithItem, NoteWithItem, Shelf, StudySession, Tag,
};
use crate::error::AppError;
use crate::srs::preview_rating_days_fast;
use std::collections::HashSet;

pub const MAX_TITLE_LEN: usize = 512;
pub const MAX_AUTHOR_LEN: usize = 256;
pub const MAX_TEXT_FIELD_LEN: usize = 2 * 1024 * 1024; // 2 MiB
pub const MAX_BOOKMARK_NOTE_LEN: usize = 16_384;
pub const MAX_BULK_IDS: usize = 10_000;
pub const MAX_BOOK_CONTENT_SECTIONS: usize = 2_500;
pub const MAX_BOOK_CONTENT_SECTION_CHARS: usize = 65_536;
pub const MAX_BOOK_CONTENT_TOTAL_BYTES: usize = 24 * 1024 * 1024;
pub const NOTE_SNIPPET_SOURCE_CHARS: usize = 400;

pub const ITEMS_COLUMNS: &str = "id, title, author, type, status, file_path, cover_path, \
    cover_preset, file_format, file_hash, file_size, page_count, current_page, is_favorite, notes, \
    finished_at, last_opened_at, created_at, updated_at, source_url, rating, publication_year, started_at";

pub const ITEMS_COLUMNS_ALIASED: &str = "i.id, i.title, i.author, i.type, i.status, i.file_path, \
    i.cover_path, i.cover_preset, i.file_format, i.file_hash, i.file_size, i.page_count, i.current_page, \
    i.is_favorite, i.notes, i.finished_at, i.last_opened_at, i.created_at, i.updated_at, i.source_url, \
    i.rating, i.publication_year, i.started_at";

pub const ITEMS_COLUMNS_ALIASED_NO_NOTES: &str = "i.id, i.title, i.author, i.type, i.status, i.file_path, \
    i.cover_path, i.cover_preset, i.file_format, i.file_hash, i.file_size, i.page_count, i.current_page, \
    i.is_favorite, '' AS notes, i.finished_at, i.last_opened_at, i.created_at, i.updated_at, i.source_url, \
    i.rating, i.publication_year, i.started_at";

pub const SHELF_COLUMNS: &str = "id, name, parent_id, category, sort_order, created_at, updated_at";

pub const TAG_COLUMNS: &str = "id, name, color, created_at";

pub const HIGHLIGHT_COLUMNS: &str = "id, item_id, quote_text, note_markdown, page_number, \
    location_cfi, color, created_at, updated_at";

pub const HIGHLIGHT_WITH_ITEM_COLUMNS: &str = "h.id, h.item_id, h.quote_text, h.note_markdown, \
    h.page_number, h.location_cfi, h.color, h.created_at, h.updated_at, \
    i.title, i.author, i.type, i.file_format, i.file_path";

pub const BOOKMARK_COLUMNS: &str = "id, item_id, page_number, location_cfi, title, note, \
    created_at, updated_at";

pub const BOOKMARK_WITH_ITEM_COLUMNS: &str = "b.id, b.item_id, b.page_number, b.location_cfi, \
    b.title, b.note, b.created_at, b.updated_at, \
    i.title, i.author, i.type, i.file_format, i.file_path";

pub const NOTE_COLUMNS: &str = "id, title, content, folder, tags_json, item_id, is_pinned, \
    created_at, updated_at";

pub const NOTE_WITH_ITEM_COLUMNS: &str = "n.id, n.title, n.content, n.folder, n.tags_json, \
    n.item_id, n.is_pinned, n.created_at, n.updated_at, i.title, i.author";

pub const STUDY_SESSION_COLUMNS: &str = "id, item_id, phase, planned_seconds, duration_seconds, \
    completed, started_at, ended_at, local_date, local_hour, created_at";

pub const FLASHCARD_WITH_ITEM_COLUMNS: &str = "f.id, f.highlight_id, f.item_id, f.card_type, \
    f.front_markdown, f.back_markdown, f.source_quote, f.page_number, f.highlight_color, \
    f.state, f.due_date, f.interval_days, f.ease_factor, f.repetitions, f.lapses, \
    f.is_suspended, f.last_reviewed_at, f.created_at, f.updated_at, \
    i.title, i.author, i.file_format, i.file_path";

pub fn validate_item_type(v: &str) -> Result<&str, AppError> {
    match v {
        "book" | "summary" | "article" | "paper" | "course" | "unsorted" => Ok(v),
        _ => Err(AppError::validation("Tipo de recurso inválido.")),
    }
}

pub fn validate_item_status(v: &str) -> Result<&str, AppError> {
    match v {
        "inbox" | "to_read" | "reading" | "reference" | "finished" => Ok(v),
        _ => Err(AppError::validation("Estado de recurso inválido.")),
    }
}

pub fn validate_file_format(v: &str) -> Result<&str, AppError> {
    match v {
        "pdf" | "epub" => Ok(v),
        _ => Err(AppError::validation("Formato de archivo inválido.")),
    }
}

pub fn validate_shelf_category(v: &str) -> Result<&str, AppError> {
    match v {
        "project" | "area" | "author" | "custom" => Ok(v),
        _ => Err(AppError::validation("Categoría de estantería inválida.")),
    }
}

pub fn validate_highlight_color(v: &str) -> Result<&str, AppError> {
    match v {
        "amber" | "sage" | "clay" | "slate" => Ok(v),
        _ => Err(AppError::validation("Color de subrayado inválido.")),
    }
}

pub fn validate_pomodoro_phase(v: &str) -> Result<&str, AppError> {
    match v {
        "focus" | "short_break" | "long_break" => Ok(v),
        _ => Err(AppError::validation("Fase Pomodoro inválida.")),
    }
}

pub fn validate_flashcard_type(v: &str) -> Result<&str, AppError> {
    match v {
        "qa" | "cloze" | "recall" => Ok(v),
        _ => Err(AppError::validation("Tipo de flashcard inválido.")),
    }
}

pub fn validate_book_index_status(v: &str) -> Result<&str, AppError> {
    match v {
        "pending" | "indexed" | "empty" | "error" => Ok(v),
        _ => Err(AppError::validation("Estado de indexación inválido.")),
    }
}

pub fn clean_book_content_text(raw: &str, max_chars: usize) -> String {
    if raw.len() <= max_chars
        && !raw.as_bytes().contains(&0)
        && !raw.contains('\u{E000}')
        && !raw.contains('\u{E001}')
    {
        return raw.to_string();
    }
    raw.chars()
        .filter(|ch| *ch != '\0' && *ch != '\u{E000}' && *ch != '\u{E001}')
        .take(max_chars)
        .collect()
}

pub fn clean_bounded_text(raw: &str, max_chars: usize) -> String {
    if raw.len() <= max_chars && !raw.as_bytes().contains(&0) {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len().min(max_chars));
    for ch in raw.chars().filter(|ch| *ch != '\0').take(max_chars) {
        out.push(ch);
    }
    out
}

pub fn normalize_note_tags(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in tags.iter().take(64) {
        let trimmed = raw
            .trim()
            .trim_start_matches('#')
            .chars()
            .filter(|ch| !ch.is_control())
            .collect::<String>();
        let collapsed = trimmed.split_whitespace().collect::<Vec<_>>().join("-");
        let limited: String = collapsed.chars().take(64).collect();
        if limited.is_empty() {
            continue;
        }
        let key = limited.to_lowercase();
        if seen.insert(key) {
            out.push(limited);
        }
    }
    out
}

pub fn parse_tags_json(raw: &str) -> Vec<String> {
    if raw == "[]" || raw.is_empty() {
        return Vec::new();
    }
    serde_json::from_str::<Vec<String>>(raw)
        .map(|tags| normalize_note_tags(&tags))
        .unwrap_or_default()
}

pub fn dedup_bulk_ids(ids: Vec<String>) -> Result<Vec<String>, AppError> {
    if ids.len() > MAX_BULK_IDS {
        return Err(AppError::validation(
            "Demasiados elementos en operación en lote.",
        ));
    }
    let mut seen = HashSet::with_capacity(ids.len());
    let mut unique = Vec::with_capacity(ids.len());
    for id in ids {
        if seen.insert(id.clone()) {
            unique.push(id);
        }
    }
    Ok(unique)
}

/// Builds a concise plain-text sidebar preview from a Markdown head slice (linear scan, no regex backtracking).
pub fn build_note_snippet(content_head: &str) -> String {
    let mut cleaned = String::with_capacity(content_head.len().min(200));
    let mut in_code_fence = false;
    let mut chars = content_head.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '`' && chars.peek() == Some(&'`') {
            chars.next();
            if chars.peek() == Some(&'`') {
                chars.next();
                in_code_fence = !in_code_fence;
                cleaned.push(' ');
                continue;
            }
        }
        if in_code_fence {
            continue;
        }
        if matches!(ch, '#' | '*' | '_' | '>' | '`') {
            cleaned.push(' ');
        } else {
            cleaned.push(ch);
        }
    }
    let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut snippet: String = collapsed.chars().take(120).collect();
    if collapsed.chars().count() > 120 {
        snippet.push('…');
    }
    snippet
}

/// Extracts normalized lowercase wikilink targets from `[[Target]]` or `[[Target|Alias]]` spans.
pub fn extract_wikilink_targets(content: &str) -> HashSet<String> {
    let mut targets = HashSet::new();
    let bytes = content.as_bytes();
    let mut i = 0usize;
    while i + 3 < bytes.len() {
        if bytes[i] == b'[' && bytes[i + 1] == b'[' {
            let start = i + 2;
            let mut end = start;
            let mut found_close = false;
            while end + 1 < bytes.len() {
                if bytes[end] == b'\n' || bytes[end] == b'\r' || bytes[end] == b'[' {
                    break;
                }
                if bytes[end] == b']' && bytes[end + 1] == b']' {
                    found_close = true;
                    break;
                }
                end += 1;
            }
            if found_close {
                let inner = &content[start..end];
                let raw_target = inner.split('|').next().unwrap_or("");
                let normalized = raw_target.trim().to_lowercase();
                if !normalized.is_empty() {
                    targets.insert(normalized);
                }
                i = end + 2;
                continue;
            }
        }
        i += 1;
    }
    targets
}

pub fn map_library_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<LibraryItem> {
    Ok(LibraryItem {
        id: row.get(0)?,
        title: row.get(1)?,
        author: row.get(2)?,
        item_type: row.get(3)?,
        status: row.get(4)?,
        file_path: row.get(5)?,
        cover_path: row.get(6)?,
        cover_preset: row.get(7)?,
        file_format: row.get(8)?,
        file_hash: row.get(9)?,
        file_size: row.get(10)?,
        page_count: row.get(11)?,
        current_page: row.get(12)?,
        is_favorite: row.get(13)?,
        notes: row.get(14)?,
        finished_at: row.get(15)?,
        last_opened_at: row.get(16)?,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
        source_url: row.get(19)?,
        rating: row.get(20)?,
        publication_year: row.get(21)?,
        started_at: row.get(22)?,
    })
}

pub fn map_shelf(row: &rusqlite::Row<'_>) -> rusqlite::Result<Shelf> {
    Ok(Shelf {
        id: row.get(0)?,
        name: row.get(1)?,
        parent_id: row.get(2)?,
        category: row.get(3)?,
        sort_order: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

pub fn map_tag(row: &rusqlite::Row<'_>) -> rusqlite::Result<Tag> {
    Ok(Tag {
        id: row.get(0)?,
        name: row.get(1)?,
        color: row.get(2)?,
        created_at: row.get(3)?,
    })
}

pub fn map_highlight(row: &rusqlite::Row<'_>) -> rusqlite::Result<Highlight> {
    Ok(Highlight {
        id: row.get(0)?,
        item_id: row.get(1)?,
        quote_text: row.get(2)?,
        note_markdown: row.get(3)?,
        page_number: row.get(4)?,
        location_cfi: row.get(5)?,
        color: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

pub fn map_highlight_with_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<HighlightWithItem> {
    Ok(HighlightWithItem {
        highlight: map_highlight(row)?,
        item_title: row.get(9)?,
        item_author: row.get(10)?,
        item_type: row.get(11)?,
        item_file_format: row.get(12)?,
        item_file_path: row.get(13)?,
    })
}

pub fn map_bookmark(row: &rusqlite::Row<'_>) -> rusqlite::Result<Bookmark> {
    Ok(Bookmark {
        id: row.get(0)?,
        item_id: row.get(1)?,
        page_number: row.get(2)?,
        location_cfi: row.get(3)?,
        title: row.get(4)?,
        note: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

pub fn map_bookmark_with_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<BookmarkWithItem> {
    Ok(BookmarkWithItem {
        bookmark: map_bookmark(row)?,
        item_title: row.get(8)?,
        item_author: row.get(9)?,
        item_type: row.get(10)?,
        item_file_format: row.get(11)?,
        item_file_path: row.get(12)?,
    })
}

pub fn map_note_base(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteWithItem> {
    let tags_json: String = row.get(4)?;
    let tags = parse_tags_json(&tags_json);
    Ok(NoteWithItem {
        id: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        folder: row.get(3)?,
        item_id: row.get(5)?,
        is_pinned: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        tags,
        item_title: None,
        item_author: None,
    })
}

pub fn map_note_with_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteWithItem> {
    let tags_json: String = row.get(4)?;
    let tags = parse_tags_json(&tags_json);
    Ok(NoteWithItem {
        id: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        folder: row.get(3)?,
        item_id: row.get(5)?,
        is_pinned: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        tags,
        item_title: row.get(9)?,
        item_author: row.get(10)?,
    })
}

pub fn map_note_meta_with_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteMetaWithItem> {
    let content_head: String = row.get(2)?;
    let tags_json: String = row.get(4)?;
    let tags = parse_tags_json(&tags_json);
    Ok(NoteMetaWithItem {
        id: row.get(0)?,
        title: row.get(1)?,
        snippet: build_note_snippet(&content_head),
        folder: row.get(3)?,
        item_id: row.get(5)?,
        is_pinned: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        tags,
        item_title: row.get(9)?,
        item_author: row.get(10)?,
    })
}

pub fn map_study_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<StudySession> {
    Ok(StudySession {
        id: row.get(0)?,
        item_id: row.get(1)?,
        phase: row.get(2)?,
        planned_seconds: row.get(3)?,
        duration_seconds: row.get(4)?,
        completed: row.get(5)?,
        started_at: row.get(6)?,
        ended_at: row.get(7)?,
        local_date: row.get(8)?,
        local_hour: row.get(9)?,
        created_at: row.get(10)?,
    })
}

pub fn map_flashcard(row: &rusqlite::Row<'_>) -> rusqlite::Result<Flashcard> {
    Ok(Flashcard {
        id: row.get(0)?,
        highlight_id: row.get(1)?,
        item_id: row.get(2)?,
        card_type: row.get(3)?,
        front_markdown: row.get(4)?,
        back_markdown: row.get(5)?,
        source_quote: row.get(6)?,
        page_number: row.get(7)?,
        highlight_color: row.get(8)?,
        state: row.get(9)?,
        due_date: row.get(10)?,
        interval_days: row.get(11)?,
        ease_factor: row.get(12)?,
        repetitions: row.get(13)?,
        lapses: row.get(14)?,
        is_suspended: row.get(15)?,
        last_reviewed_at: row.get(16)?,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
    })
}

pub fn map_flashcard_with_item(
    row: &rusqlite::Row<'_>,
    today_local_date: &str,
    today_days: i64,
) -> rusqlite::Result<FlashcardWithItem> {
    let card = map_flashcard(row)?;
    let rating_preview_days = preview_rating_days_fast(
        &card.state,
        card.repetitions,
        card.interval_days,
        card.ease_factor,
        card.lapses,
        Some(card.due_date.as_str()),
        today_local_date,
        today_days,
        &card.id,
    );
    Ok(FlashcardWithItem {
        card,
        item_title: row.get(19)?,
        item_author: row.get(20)?,
        item_file_format: row.get(21)?,
        item_file_path: row.get(22)?,
        rating_preview_days,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_bounded_text_fast_and_slow_paths_match() {
        assert_eq!(clean_bounded_text("Hola mundo", 64), "Hola mundo");
        assert_eq!(clean_bounded_text("a\0b\0c", 64), "abc");
        assert_eq!(clean_bounded_text("Café📚123", 5), "Café📚");
    }

    #[test]
    fn extracts_wikilink_targets_and_builds_snippets() {
        let targets = extract_wikilink_targets(
            "Ver [[Arquitectura Local|la arquitectura]] y [[Diseño]] pero no [[incompleto\n]] ni [[]].",
        );
        assert!(targets.contains("arquitectura local"));
        assert!(targets.contains("diseño"));
        assert_eq!(targets.len(), 2);

        let snippet = build_note_snippet("# Título\n```rust\nlet x = 1;\n```\n> *Idea* clave");
        assert_eq!(snippet, "Título Idea clave");
    }
}
