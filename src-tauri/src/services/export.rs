use crate::db::repos::{parse_tags_json, NOTE_WITH_ITEM_COLUMNS};
use crate::db::DbState;
use crate::error::AppError;
use crate::services::storage::retry_fs_op;
use crate::validation::{
    ensure_not_symlink, is_windows_reserved_name, reject_unsafe_os_path,
    sanitize_note_folder_segments, strip_windows_verbatim_prefix, validate_item_id,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use tauri_plugin_dialog::DialogExt;

const MAX_FILENAME_STEM_CHARS: usize = 120;
pub const MAX_SINGLE_EXPORT_BYTES: usize = 16 * 1024 * 1024; // 16 MiB
const MAX_VAULT_ENTRIES: usize = 10_000;
const MAX_VAULT_TOTAL_BYTES: usize = 200 * 1024 * 1024; // 200 MiB
const MAX_ANKI_EXPORT_CARDS: usize = 50_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct VaultExportReport {
    #[cfg_attr(test, ts(type = "number"))]
    pub exported_count: usize,
    pub root_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AnkiExportReport {
    pub path: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub exported_count: usize,
}

fn is_forbidden_filename_char(ch: char) -> bool {
    ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
}

fn sanitize_stem(raw: &str, strip_suffixes: &[&str], default_stem: &str) -> String {
    let trimmed_raw = raw.trim();
    let raw_bytes = trimmed_raw.as_bytes();
    let mut without_ext = trimmed_raw;
    for suffix in strip_suffixes {
        let s_len = suffix.len();
        if raw_bytes.len() >= s_len
            && raw_bytes[raw_bytes.len() - s_len..].eq_ignore_ascii_case(suffix.as_bytes())
        {
            without_ext = &trimmed_raw[..raw_bytes.len() - s_len];
            break;
        }
    }

    let cleaned: String = without_ext
        .chars()
        .map(|ch| {
            if is_forbidden_filename_char(ch) {
                ' '
            } else {
                ch
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    let trimmed = cleaned.trim_matches(|ch: char| ch == '.' || ch == ' ');
    let limited: String = trimmed.chars().take(MAX_FILENAME_STEM_CHARS).collect();
    let final_stem = limited.trim_matches(|ch: char| ch == '.' || ch == ' ');

    if final_stem.is_empty() {
        default_stem.to_string()
    } else if is_windows_reserved_name(final_stem) {
        format!("_{final_stem}")
    } else {
        final_stem.to_string()
    }
}

pub fn sanitize_filename(raw: &str) -> String {
    let stem = sanitize_stem(raw, &[".md"], "Nota sin titulo");
    format!("{stem}.md")
}

pub fn sanitize_tsv_filename(raw: &str) -> String {
    let stem = sanitize_stem(raw, &[".tsv", ".txt"], "librory-flashcards");
    format!("{stem}.tsv")
}

pub fn sanitize_folder_segments(folder: &str) -> Vec<String> {
    sanitize_note_folder_segments(folder)
}

fn ensure_allowed_extension(
    path: &Path,
    allowed_exts: &[&str],
    fallback_ext: &str,
    default_stem: &str,
) -> PathBuf {
    match path.extension().and_then(|ext| ext.to_str()) {
        Some(ext)
            if allowed_exts
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed)) =>
        {
            path.to_path_buf()
        }
        _ => {
            let mut updated = path.to_path_buf();
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(default_stem);
            updated.set_file_name(format!("{file_name}.{fallback_ext}"));
            updated
        }
    }
}

fn normalized_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

fn escape_yaml_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('"');
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\r' => {}
            '\n' => out.push_str("\\n"),
            '\t' | '\u{0085}' | '\u{2028}' | '\u{2029}' => out.push(' '),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Rewrites `[[wikilinks]]` outside fenced code blocks and inline code spans whenever a note title
/// changed due to filename sanitization or duplicate-title collision (`Ideas` -> `Ideas (2)`).
pub fn rewrite_wikilinks_for_export(
    content: &str,
    stem_by_lower_title: &HashMap<String, String>,
) -> String {
    if stem_by_lower_title.is_empty() || !content.contains("[[") {
        return content.to_string();
    }

    let bytes = content.as_bytes();
    let mut out = String::with_capacity(content.len());
    let mut i = 0usize;
    let mut in_fence = false;
    let mut in_inline_code = false;

    while i < bytes.len() {
        let at_line_start = i == 0 || bytes[i - 1] == b'\n';
        if !in_inline_code && at_line_start && bytes[i..].starts_with(b"```") {
            in_fence = !in_fence;
            out.push_str("```");
            i += 3;
            continue;
        }
        if !in_fence && bytes[i] == b'`' {
            in_inline_code = !in_inline_code;
            out.push('`');
            i += 1;
            continue;
        }
        if !in_fence
            && !in_inline_code
            && i + 3 < bytes.len()
            && bytes[i] == b'['
            && bytes[i + 1] == b'['
        {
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
                let (target_and_heading, explicit_alias) = match inner.split_once('|') {
                    Some((t, a)) => (t, Some(a)),
                    None => (inner, None),
                };
                let (raw_target, heading) = match target_and_heading.split_once('#') {
                    Some((t, h)) => (t, Some(h)),
                    None => (target_and_heading, None),
                };
                let trimmed_target = raw_target.trim();
                let key = trimmed_target.to_lowercase();
                if let Some(resolved_stem) = stem_by_lower_title.get(&key) {
                    if !resolved_stem.eq_ignore_ascii_case(trimmed_target) {
                        out.push_str("[[");
                        out.push_str(resolved_stem);
                        if let Some(h) = heading {
                            out.push('#');
                            out.push_str(h);
                        }
                        if let Some(a) = explicit_alias {
                            out.push('|');
                            out.push_str(a);
                        } else {
                            out.push('|');
                            out.push_str(trimmed_target);
                        }
                        out.push_str("]]");
                        i = end + 2;
                        continue;
                    }
                }
            }
        }
        let ch = content[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn pre_populate_used_keys_for_dir(
    target_dir: &Path,
    scanned_dirs: &mut HashSet<PathBuf>,
    used_keys: &mut HashSet<String>,
) {
    if !scanned_dirs.insert(target_dir.to_path_buf()) {
        return;
    }
    if let Ok(entries) = fs::read_dir(target_dir) {
        for entry in entries.flatten() {
            used_keys.insert(normalized_key(&entry.path()));
        }
    }
}

fn allocate_unique_vault_path(
    target_dir: &Path,
    filename: &str,
    used_keys: &mut HashSet<String>,
) -> Result<(PathBuf, String), String> {
    let base = sanitize_filename(filename);
    let base_stem = base.strip_suffix(".md").unwrap_or(&base);

    for counter in 1usize..=10_000 {
        let stem = if counter == 1 {
            base_stem.to_string()
        } else {
            format!("{base_stem} ({counter})")
        };
        let candidate = target_dir.join(format!("{stem}.md"));
        let key = normalized_key(&candidate);
        if !used_keys.insert(key) {
            continue;
        }
        return Ok((candidate, stem));
    }

    Err("No se pudo asignar un nombre único para el archivo exportado.".to_string())
}

fn prepare_export_target_path(
    target_path: &Path,
    allowed_exts: &[&str],
    fallback_ext: &str,
    default_stem: &str,
) -> Result<(PathBuf, PathBuf), String> {
    reject_unsafe_os_path(target_path)?;

    let resolved = ensure_allowed_extension(target_path, allowed_exts, fallback_ext, default_stem);
    reject_unsafe_os_path(&resolved)?;
    if let Some(stem) = resolved.file_stem().and_then(|s| s.to_str()) {
        if is_windows_reserved_name(stem) {
            return Err(
                "El nombre de archivo destino es un nombre reservado del sistema.".to_string(),
            );
        }
    }

    ensure_not_symlink(&resolved)?;
    let Some(parent) = resolved.parent() else {
        return Err("La ruta destino no contiene una carpeta válida.".to_string());
    };
    if parent.as_os_str().is_empty() || !parent.is_dir() {
        return Err("La carpeta destino seleccionada no existe.".to_string());
    }
    ensure_not_symlink(parent)?;
    let parent_buf = parent.to_path_buf();
    Ok((resolved, parent_buf))
}

fn write_single_checked_with_extensions(
    target_path: &Path,
    content: &str,
    allowed_exts: &[&str],
    fallback_ext: &str,
    default_stem: &str,
    size_error_msg: &str,
) -> Result<String, String> {
    if content.len() > MAX_SINGLE_EXPORT_BYTES {
        return Err(size_error_msg.to_string());
    }
    let (resolved, parent) =
        prepare_export_target_path(target_path, allowed_exts, fallback_ext, default_stem)?;

    let tmp_path = parent.join(format!(".librory_export_{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> Result<(), String> {
        let mut tmp = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|_| "No se pudo crear el archivo temporal de exportación.".to_string())?;
        tmp.write_all(content.as_bytes())
            .map_err(|_| "No se pudo escribir el archivo exportado.".to_string())?;
        tmp.sync_all()
            .map_err(|_| "No se pudo confirmar la escritura del archivo exportado.".to_string())?;
        drop(tmp);

        ensure_not_symlink(&parent)?;
        ensure_not_symlink(&resolved)?;
        retry_fs_op(|| fs::rename(&tmp_path, &resolved))
            .map_err(|_| "No se pudo guardar el archivo exportado.".to_string())?;
        Ok(())
    })();

    if result.is_err() {
        let _ = retry_fs_op(|| fs::remove_file(&tmp_path));
    }
    result?;

    Ok(strip_windows_verbatim_prefix(&resolved))
}

fn write_single_markdown_checked(target_path: &Path, content: &str) -> Result<String, String> {
    write_single_checked_with_extensions(
        target_path,
        content,
        &["md"],
        "md",
        "nota",
        "La nota excede el tamaño máximo permitido para exportación (16 MB).",
    )
}

#[cfg(test)]
fn write_single_tsv_checked(target_path: &Path, content: &str) -> Result<String, String> {
    write_single_checked_with_extensions(
        target_path,
        content,
        &["tsv", "txt"],
        "tsv",
        "librory-flashcards",
        "El archivo TSV excede el tamaño máximo permitido para exportación (16 MB).",
    )
}

struct DbNoteExportRow {
    title: String,
    content: String,
    folder: String,
    tags: Vec<String>,
    created_at: String,
    updated_at: String,
    item_title: Option<String>,
    item_author: Option<String>,
}

fn build_obsidian_markdown_from_row(note: &DbNoteExportRow, rewritten_content: &str) -> String {
    let title = if note.title.trim().is_empty() {
        "Nota sin título"
    } else {
        note.title.trim()
    };
    let mut fm = vec![
        "---".to_string(),
        format!("title: {}", escape_yaml_string(title)),
        format!("created: {}", escape_yaml_string(&note.created_at)),
        format!("updated: {}", escape_yaml_string(&note.updated_at)),
    ];

    let safe_folder = sanitize_folder_segments(&note.folder).join("/");
    if !safe_folder.is_empty() {
        fm.push(format!("folder: {}", escape_yaml_string(&safe_folder)));
    }
    if let Some(ref book) = note.item_title {
        fm.push(format!("book: {}", escape_yaml_string(book)));
    }
    if let Some(ref author) = note.item_author {
        fm.push(format!("author: {}", escape_yaml_string(author)));
    }
    if !note.tags.is_empty() {
        fm.push("tags:".to_string());
        for tag in &note.tags {
            fm.push(format!("  - {}", escape_yaml_string(tag)));
        }
    }
    fm.push("---".to_string());
    fm.push(String::new());

    let normalized_body = rewritten_content.replace("\r\n", "\n");
    let trailing = if normalized_body.ends_with('\n') || normalized_body.is_empty() {
        normalized_body
    } else {
        format!("{normalized_body}\n")
    };
    format!("{}{trailing}", fm.join("\n"))
}

fn resolve_validated_dir(
    canonical_root: &Path,
    segments: &[String],
    validated_dirs: &mut HashMap<Vec<String>, PathBuf>,
) -> Result<PathBuf, String> {
    if let Some(cached) = validated_dirs.get(segments) {
        return Ok(cached.clone());
    }
    let mut current = canonical_root.to_path_buf();
    let mut prefix = Vec::with_capacity(segments.len());
    for seg in segments {
        prefix.push(seg.clone());
        if let Some(cached_prefix) = validated_dirs.get(&prefix) {
            current = cached_prefix.clone();
            continue;
        }
        current.push(seg);
        ensure_not_symlink(&current)?;
        if !current.exists() {
            fs::create_dir(&current)
                .map_err(|_| "No se pudo crear la subcarpeta de notas.".to_string())?;
        }
        ensure_not_symlink(&current)?;
        let canonical_seg = fs::canonicalize(&current)
            .map_err(|_| "No se pudo resolver la subcarpeta de notas.".to_string())?;
        if !canonical_seg.starts_with(canonical_root) {
            return Err("La ruta solicitada escapa del directorio permitido.".to_string());
        }
        current = canonical_seg;
        validated_dirs.insert(prefix.clone(), current.clone());
    }
    Ok(current)
}

/// Streams all notes directly from SQLite to an Obsidian vault folder on disk (0 B JSON IPC),
/// rewriting `[[wikilinks]]` whose target filenames changed via sanitization or collision suffixing.
pub fn export_obsidian_vault_from_db(
    pool: &DbState,
    root: &Path,
) -> Result<VaultExportReport, AppError> {
    let notes: Vec<DbNoteExportRow> = pool.with_read_tx(|tx| {
        let (note_count, raw_total_bytes): (i64, i64) = tx
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(length(CAST(content AS BLOB))), 0) FROM notes",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|err| AppError::from_sqlite("Error verificando volumen de notas", err))?;
        if note_count <= 0 {
            return Err(AppError::validation("No hay notas para exportar."));
        }
        if note_count as u64 > MAX_VAULT_ENTRIES as u64 {
            return Err(AppError::validation(
                "La exportación excede el límite máximo de notas por lote.",
            ));
        }
        if raw_total_bytes < 0 || (raw_total_bytes as u64) > MAX_VAULT_TOTAL_BYTES as u64 {
            return Err(AppError::validation(
                "La exportación supera el límite máximo de 200 MB.",
            ));
        }

        let sql = format!(
            "SELECT {NOTE_WITH_ITEM_COLUMNS}
             FROM notes n
             LEFT JOIN items i ON i.id = n.item_id
             ORDER BY n.is_pinned DESC, n.updated_at DESC
             LIMIT 10001"
        );
        let mut stmt = tx
            .prepare_cached(&sql)
            .map_err(|err| AppError::from_sqlite("Error consultando notas para exportar", err))?;
        let rows = stmt
            .query_map([], |r| {
                let tags_json: String = r.get(4)?;
                Ok(DbNoteExportRow {
                    title: r.get(1)?,
                    content: r.get(2)?,
                    folder: r.get(3)?,
                    tags: parse_tags_json(&tags_json),
                    created_at: r.get(7)?,
                    updated_at: r.get(8)?,
                    item_title: r.get(9)?,
                    item_author: r.get(10)?,
                })
            })
            .map_err(|err| AppError::from_sqlite("Error leyendo notas para exportar", err))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo filas de notas", err))?;
        Ok(rows)
    })?;

    if notes.is_empty() {
        return Err(AppError::validation("No hay notas para exportar."));
    }
    if notes.len() > MAX_VAULT_ENTRIES {
        return Err(AppError::validation(
            "La exportación excede el límite máximo de notas por lote.",
        ));
    }

    reject_unsafe_os_path(root).map_err(AppError::validation)?;
    ensure_not_symlink(root).map_err(AppError::validation)?;
    fs::create_dir_all(root)
        .map_err(|_| AppError::io("No se pudo preparar la carpeta destino de la bóveda."))?;
    ensure_not_symlink(root).map_err(AppError::validation)?;

    let canonical_root = fs::canonicalize(root)
        .map_err(|_| AppError::io("No se pudo resolver la carpeta de la bóveda."))?;

    let mut validated_dirs: HashMap<Vec<String>, PathBuf> = HashMap::new();
    validated_dirs.insert(Vec::new(), canonical_root.clone());

    let mut used_keys = HashSet::new();
    let mut scanned_dirs: HashSet<PathBuf> = HashSet::new();
    let mut planned_paths: Vec<(PathBuf, usize)> = Vec::with_capacity(notes.len());
    let mut stem_by_lower_title: HashMap<String, String> = HashMap::with_capacity(notes.len());

    // Pass 1: Allocate unique target paths and record resolved stems for wikilink rewriting.
    for (idx, note) in notes.iter().enumerate() {
        let segments = sanitize_folder_segments(&note.folder);
        let target_dir = resolve_validated_dir(&canonical_root, &segments, &mut validated_dirs)
            .map_err(AppError::io)?;
        pre_populate_used_keys_for_dir(&target_dir, &mut scanned_dirs, &mut used_keys);
        let (candidate_path, resolved_stem) =
            allocate_unique_vault_path(&target_dir, &note.title, &mut used_keys)
                .map_err(AppError::io)?;
        let title_key = note.title.trim().to_lowercase();
        if !title_key.is_empty() {
            stem_by_lower_title
                .entry(title_key)
                .or_insert(resolved_stem);
        }
        planned_paths.push((candidate_path, idx));
    }

    // Pass 2: Format Markdown with rewritten wikilinks and write atomically.
    let mut total_bytes: usize = 0;
    let mut exported_count = 0usize;
    for (target_path, idx) in planned_paths {
        let note = &notes[idx];
        let rewritten_body = rewrite_wikilinks_for_export(&note.content, &stem_by_lower_title);
        let md = build_obsidian_markdown_from_row(note, &rewritten_body);
        total_bytes = total_bytes
            .checked_add(md.len())
            .ok_or_else(|| AppError::validation("La exportación excede el límite de tamaño."))?;
        if total_bytes > MAX_VAULT_TOTAL_BYTES {
            return Err(AppError::validation(
                "La exportación supera el límite máximo de 200 MB.",
            ));
        }

        if let Some(parent) = target_path.parent() {
            ensure_not_symlink(parent).map_err(AppError::validation)?;
        }
        ensure_not_symlink(&target_path).map_err(AppError::validation)?;
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target_path)
            .map_err(|_| {
                AppError::io("No se pudo crear el archivo Markdown en la bóveda destino.")
            })?;
        let mut writer = BufWriter::new(file);
        if writer.write_all(md.as_bytes()).is_err() || writer.flush().is_err() {
            drop(writer);
            let _ = retry_fs_op(|| fs::remove_file(&target_path));
            return Err(AppError::io(
                "No se pudo escribir el archivo Markdown exportado.",
            ));
        }
        exported_count += 1;
    }

    Ok(VaultExportReport {
        exported_count,
        root_dir: strip_windows_verbatim_prefix(&canonical_root),
    })
}

pub async fn export_obsidian_vault_from_db_service(
    app: tauri::AppHandle,
    pool: DbState,
) -> Result<Option<VaultExportReport>, AppError> {
    let has_notes: bool = pool
        .run_read(|conn| {
            conn.query_row("SELECT EXISTS(SELECT 1 FROM notes)", [], |r| {
                r.get::<_, i64>(0)
            })
            .map(|v| v != 0)
            .map_err(|err| AppError::from_sqlite("Error verificando notas", err))
        })
        .await?;
    if !has_notes {
        return Ok(None);
    }

    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("Seleccionar carpeta para exportar bóveda (Obsidian)")
            .set_can_create_directories(true)
            .blocking_pick_folder();

        let Some(folder_path) = picked else {
            return Ok(None);
        };
        let root_path = folder_path.into_path().map_err(|_| {
            AppError::validation("La carpeta seleccionada no es una ruta local válida.")
        })?;

        let report = export_obsidian_vault_from_db(&pool, &root_path)?;
        Ok(Some(report))
    })
    .await
    .map_err(|_| AppError::internal("Error interno durante la exportación de la bóveda."))?
}

fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

fn escape_html_and_breaks(raw: &str) -> String {
    escape_html(raw)
        .replace('\t', "    ")
        .replace("\r\n", "<br>")
        .replace(['\r', '\n'], "<br>")
}

/// Normalizes `{{text}}` shorthand to `{{c1::text}}` while keeping `{{cN::text::hint}}` intact.
pub fn normalize_cloze_for_anki_rust(text: &str) -> String {
    if !text.contains("{{") {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0usize;
    while cursor < text.len() {
        let Some(rel_open) = text[cursor..].find("{{") else {
            out.push_str(&text[cursor..]);
            break;
        };
        let open = cursor + rel_open;
        out.push_str(&text[cursor..open]);
        let search_from = open + 2;
        let Some(rel_close) = text[search_from..].find("}}") else {
            out.push_str(&text[open..]);
            break;
        };
        let close = search_from + rel_close;
        if let Some(nested_rel) = text[search_from..close].find("{{") {
            let nested = search_from + nested_rel;
            out.push_str(&text[open..nested]);
            cursor = nested;
            continue;
        }
        let inner = &text[search_from..close];
        let mut index = 1u32;
        let mut body = inner;
        if (inner.starts_with('c') || inner.starts_with('C')) && inner.len() >= 4 {
            if let Some(colon) = inner[1..].find("::") {
                let num_part = &inner[1..1 + colon];
                if !num_part.is_empty() && num_part.bytes().all(|b| b.is_ascii_digit()) {
                    if let Ok(parsed) = num_part.parse::<u32>() {
                        if (1..=999).contains(&parsed) {
                            index = parsed;
                            body = &inner[1 + colon + 2..];
                        }
                    }
                }
            }
        }
        let (answer, hint) = match body.split_once("::") {
            Some((a, h)) => (a, Some(h.trim()).filter(|s| !s.is_empty())),
            None => (body, None),
        };
        if answer.trim().is_empty() {
            out.push_str(&text[open..close + 2]);
        } else if let Some(h) = hint {
            out.push_str(&format!("{{{{c{index}::{answer}::{h}}}}}"));
        } else {
            out.push_str(&format!("{{{{c{index}::{answer}}}}}"));
        }
        cursor = close + 2;
    }
    out
}

fn format_delimited_pair(input: &str, delim: &str, open_tag: &str, close_tag: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    let d_len = delim.len();
    while cursor < input.len() {
        let Some(rel_start) = input[cursor..].find(delim) else {
            out.push_str(&input[cursor..]);
            break;
        };
        let start = cursor + rel_start;
        let after = start + d_len;
        let Some(rel_end) = input[after..].find(delim) else {
            out.push_str(&input[cursor..]);
            break;
        };
        let end = after + rel_end;
        let inner = &input[after..end];
        if inner.is_empty() || inner.contains('\n') {
            out.push_str(&input[cursor..after]);
            cursor = after;
            continue;
        }
        out.push_str(&input[cursor..start]);
        out.push_str(open_tag);
        out.push_str(inner);
        out.push_str(close_tag);
        cursor = end + d_len;
    }
    out
}

fn format_single_italic_markers(input: &str, marker: char) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let m_byte = marker as u8;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == m_byte {
            let prev_is_word = i > 0
                && input[..i]
                    .chars()
                    .next_back()
                    .is_some_and(|c| c.is_alphanumeric() || c == '_');
            if !prev_is_word {
                if let Some(rel_close) = input[i + 1..].find(marker) {
                    let close = i + 1 + rel_close;
                    let inner = &input[i + 1..close];
                    let next_is_word = input[close + 1..]
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_alphanumeric() || c == '_');
                    if !inner.is_empty() && !inner.contains('\n') && !next_is_word {
                        out.push_str("<em>");
                        out.push_str(inner);
                        out.push_str("</em>");
                        i = close + 1;
                        continue;
                    }
                }
            }
        }
        let ch = input[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn format_inline_markdown_anki(raw_line: &str) -> String {
    if raw_line.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(raw_line.len());
    let mut cursor = 0usize;
    while cursor < raw_line.len() {
        let Some(rel_tick) = raw_line[cursor..].find('`') else {
            out.push_str(&format_plain_inline_anki(&raw_line[cursor..]));
            break;
        };
        let tick = cursor + rel_tick;
        let Some(rel_close) = raw_line[tick + 1..].find('`') else {
            out.push_str(&format_plain_inline_anki(&raw_line[cursor..]));
            break;
        };
        let close = tick + 1 + rel_close;
        if tick > cursor {
            out.push_str(&format_plain_inline_anki(&raw_line[cursor..tick]));
        }
        out.push_str("<code>");
        out.push_str(&escape_html(&raw_line[tick + 1..close]));
        out.push_str("</code>");
        cursor = close + 1;
    }
    out
}

fn format_plain_inline_anki(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let escaped = escape_html(raw);
    let bolded = format_delimited_pair(&escaped, "**", "<strong>", "</strong>");
    let struck = format_delimited_pair(&bolded, "~~", "<del>", "</del>");
    let italic_star = format_single_italic_markers(&struck, '*');
    format_single_italic_markers(&italic_star, '_')
}

fn render_lines_segment_anki(segment: &str) -> String {
    let lines: Vec<&str> = segment.split('\n').collect();
    let mut blocks: Vec<String> = Vec::new();
    let mut i = 0usize;

    fn parse_ul(line: &str) -> Option<&str> {
        let t = line.trim();
        t.strip_prefix("- ")
            .or_else(|| t.strip_prefix("* "))
            .map(str::trim_start)
            .filter(|s| !s.is_empty())
    }
    fn parse_ol(line: &str) -> Option<&str> {
        let t = line.trim();
        let digits = t.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 && t[digits..].starts_with(". ") {
            let rest = t[digits + 2..].trim_start();
            if !rest.is_empty() {
                return Some(rest);
            }
        }
        None
    }
    fn parse_heading(line: &str) -> Option<&str> {
        let t = line.trim();
        let hashes = t.bytes().take_while(|&b| b == b'#').count();
        if (1..=6).contains(&hashes) && t[hashes..].starts_with(' ') {
            let rest = t[hashes + 1..].trim_start();
            if !rest.is_empty() {
                return Some(rest);
            }
        }
        None
    }

    while i < lines.len() {
        let trimmed = lines[i].trim();
        if trimmed.is_empty() {
            i += 1;
            continue;
        }
        if parse_ul(lines[i]).is_some() {
            let mut items = Vec::new();
            while i < lines.len() {
                let Some(body) = parse_ul(lines[i]) else {
                    break;
                };
                items.push(format!("<li>{}</li>", format_inline_markdown_anki(body)));
                i += 1;
            }
            blocks.push(format!("<ul>{}</ul>", items.join("")));
            continue;
        }
        if parse_ol(lines[i]).is_some() {
            let mut items = Vec::new();
            while i < lines.len() {
                let Some(body) = parse_ol(lines[i]) else {
                    break;
                };
                items.push(format!("<li>{}</li>", format_inline_markdown_anki(body)));
                i += 1;
            }
            blocks.push(format!("<ol>{}</ol>", items.join("")));
            continue;
        }
        if trimmed.starts_with('>') {
            let mut quote_lines = Vec::new();
            while i < lines.len() {
                let t = lines[i].trim();
                let Some(rest) = t.strip_prefix('>') else {
                    break;
                };
                let body = rest.strip_prefix(' ').unwrap_or(rest);
                quote_lines.push(format_inline_markdown_anki(body));
                i += 1;
            }
            blocks.push(format!(
                "<blockquote>{}</blockquote>",
                quote_lines.join("<br>")
            ));
            continue;
        }
        if let Some(h_body) = parse_heading(lines[i]) {
            blocks.push(format!(
                "<strong>{}</strong>",
                format_inline_markdown_anki(h_body)
            ));
            i += 1;
            continue;
        }
        let mut para = Vec::new();
        while i < lines.len() {
            let cur = lines[i];
            let cur_t = cur.trim();
            if cur_t.is_empty()
                || parse_ul(cur).is_some()
                || parse_ol(cur).is_some()
                || cur_t.starts_with('>')
                || parse_heading(cur).is_some()
            {
                break;
            }
            para.push(format_inline_markdown_anki(cur));
            i += 1;
        }
        blocks.push(para.join("<br>"));
    }

    blocks.join("<br>")
}

pub fn render_markdown_to_anki_html(raw: &str) -> String {
    let normalized = raw
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\t', "    ")
        .trim()
        .to_string();
    if normalized.is_empty() {
        return String::new();
    }

    let mut html_parts = Vec::new();
    let mut cursor = 0usize;
    while cursor < normalized.len() {
        let Some(rel_start) = normalized[cursor..].find("```") else {
            let rendered = render_lines_segment_anki(&normalized[cursor..]);
            if !rendered.is_empty() {
                html_parts.push(rendered);
            }
            break;
        };
        let fence_start = cursor + rel_start;
        let Some(rel_end) = normalized[fence_start + 3..].find("```") else {
            let rendered = render_lines_segment_anki(&normalized[cursor..]);
            if !rendered.is_empty() {
                html_parts.push(rendered);
            }
            break;
        };
        let fence_end = fence_start + 3 + rel_end;
        if fence_start > cursor {
            let rendered = render_lines_segment_anki(&normalized[cursor..fence_start]);
            if !rendered.is_empty() {
                html_parts.push(rendered);
            }
        }
        let mut code_body = &normalized[fence_start + 3..fence_end];
        if let Some(nl) = code_body.find('\n') {
            let lang = code_body[..nl].trim();
            if lang.len() <= 24
                && lang
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '+' | '-'))
            {
                code_body = &code_body[nl + 1..];
            }
        }
        let trimmed_code = code_body.trim_matches('\n');
        html_parts.push(format!(
            "<pre><code>{}</code></pre>",
            escape_html(trimmed_code).replace('\n', "<br>")
        ));
        cursor = fence_end + 3;
    }

    html_parts
        .join("<br>")
        .replace(['\r', '\n'], "<br>")
        .replace('\t', "    ")
}

fn sanitize_anki_tag_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut last_underscore = false;
    for ch in raw.chars() {
        let folded = match ch {
            'á' | 'à' | 'ä' | 'â' | 'Á' | 'À' | 'Ä' | 'Â' => 'a',
            'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' | 'Ó' | 'Ò' | 'Ö' | 'Ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
            'ñ' | 'Ñ' => 'n',
            _ => ch.to_ascii_lowercase(),
        };
        if folded.is_ascii_alphanumeric() {
            out.push(folded);
            last_underscore = false;
        } else if !last_underscore && !out.is_empty() {
            out.push('_');
            last_underscore = true;
        }
        if out.len() >= 40 {
            break;
        }
    }
    out.trim_end_matches('_').to_string()
}

struct DbAnkiCardRow {
    card_type: String,
    front_markdown: String,
    back_markdown: String,
    source_quote: String,
    page_number: Option<i64>,
    item_title: Option<String>,
    item_author: Option<String>,
    item_file_format: Option<String>,
}

fn sanitize_anki_card_type(raw: &str) -> &'static str {
    match raw {
        "cloze" => "cloze",
        "recall" => "recall",
        _ => "qa",
    }
}

fn format_anki_tsv_line(card: &DbAnkiCardRow) -> String {
    let safe_card_type = sanitize_anki_card_type(&card.card_type);
    let notetype = if safe_card_type == "cloze" {
        "Cloze"
    } else {
        "Basic"
    };
    let raw_front = if safe_card_type == "cloze" {
        normalize_cloze_for_anki_rust(card.front_markdown.trim())
    } else {
        card.front_markdown.trim().to_string()
    };
    let front_html = render_markdown_to_anki_html(&raw_front);

    let mut back_parts = Vec::new();
    let trimmed_back = card.back_markdown.trim();
    if !trimmed_back.is_empty() {
        back_parts.push(render_markdown_to_anki_html(trimmed_back));
    }

    let trimmed_quote = card.source_quote.trim();
    if !trimmed_quote.is_empty()
        && trimmed_quote != card.front_markdown.trim()
        && trimmed_quote != trimmed_back
    {
        back_parts.push(format!(
            "<blockquote>{}</blockquote>",
            render_markdown_to_anki_html(trimmed_quote)
        ));
    }

    let has_page = card.page_number.is_some_and(|p| p > 0);
    if card.item_title.is_some() || has_page {
        let unit_label = if card.item_file_format.as_deref() == Some("epub") {
            "cap."
        } else {
            "pág."
        };
        let title_part = card
            .item_title
            .as_deref()
            .map(escape_html_and_breaks)
            .unwrap_or_default();
        let author_part = card
            .item_author
            .as_deref()
            .filter(|a| !a.trim().is_empty())
            .map(|a| format!(" ({})", escape_html_and_breaks(a)))
            .unwrap_or_default();
        let page_part = match card.page_number {
            Some(p) if p > 0 => {
                let prefix = if title_part.is_empty() { "" } else { ", " };
                format!("{prefix}{unit_label} {p}")
            }
            _ => String::new(),
        };
        back_parts.push(format!("<em>{title_part}{author_part}{page_part}</em>"));
    }

    let back_html = back_parts
        .join("<br><br>")
        .replace(['\r', '\n'], "<br>")
        .replace('\t', "    ");

    let mut tags = vec!["librory".to_string(), format!("librory::{safe_card_type}")];
    if let Some(ref title) = card.item_title {
        let slug = sanitize_anki_tag_slug(title);
        if !slug.is_empty() {
            tags.push(format!("book::{slug}"));
        }
    }
    format!("{notetype}\t{front_html}\t{back_html}\t{}", tags.join(" "))
}

#[cfg(test)]
fn build_anki_tsv_from_rows(rows: &[DbAnkiCardRow]) -> String {
    let mut lines = vec![
        "#separator:tab".to_string(),
        "#html:true".to_string(),
        "#notetype column:1".to_string(),
        "#tags column:4".to_string(),
    ];
    for card in rows {
        lines.push(format_anki_tsv_line(card));
    }
    format!("{}\n", lines.join("\n"))
}

/// Streams active flashcards directly from SQLite into an Anki-ready `.tsv` file on disk
/// without buffering the entire export in memory.
pub fn export_anki_tsv_from_db(
    pool: &DbState,
    item_id: Option<&str>,
    target_path: &Path,
) -> Result<AnkiExportReport, AppError> {
    let filter_item_id = match item_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(iid) => {
            validate_item_id(iid).map_err(AppError::validation)?;
            Some(iid.to_string())
        }
        None => None,
    };

    // Pre-check volume before validating/touching destination or allocating rows.
    pool.with_read(|conn| {
        let (card_count, raw_total_bytes): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*),
                        COALESCE(SUM(
                            length(CAST(f.front_markdown AS BLOB))
                            + length(CAST(f.back_markdown AS BLOB))
                            + length(CAST(f.source_quote AS BLOB))
                        ), 0)
                 FROM flashcards f
                 WHERE f.is_suspended = 0
                   AND (?1 IS NULL OR f.item_id = ?1)",
                rusqlite::params![filter_item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|err| AppError::from_sqlite("Error verificando volumen de flashcards", err))?;
        if card_count <= 0 {
            return Err(AppError::validation(
                "No hay flashcards activas para exportar.",
            ));
        }
        if card_count as u64 > MAX_ANKI_EXPORT_CARDS as u64 {
            return Err(AppError::validation(
                "La exportación excede el límite máximo de flashcards por archivo.",
            ));
        }
        if raw_total_bytes < 0 || (raw_total_bytes as u64) > MAX_SINGLE_EXPORT_BYTES as u64 {
            return Err(AppError::validation(
                "El archivo TSV excede el tamaño máximo permitido para exportación (16 MB).",
            ));
        }
        Ok(())
    })?;

    let (resolved, parent) =
        prepare_export_target_path(target_path, &["tsv", "txt"], "tsv", "librory-flashcards")
            .map_err(AppError::validation)?;

    let tmp_path = parent.join(format!(".librory_export_{}.tmp", uuid::Uuid::new_v4()));
    let stream_res = (|| -> Result<usize, AppError> {
        let tmp_file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|_| AppError::io("No se pudo crear el archivo temporal de exportación."))?;
        let mut writer = BufWriter::new(tmp_file);
        let header = "#separator:tab\n#html:true\n#notetype column:1\n#tags column:4\n";
        let mut total_bytes = header.len();
        writer
            .write_all(header.as_bytes())
            .map_err(|_| AppError::io("No se pudo escribir el encabezado TSV."))?;

        let exported_count = pool.with_read(|conn| {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT f.card_type, f.front_markdown, f.back_markdown, f.source_quote,
                            f.page_number, i.title, i.author, i.file_format
                     FROM flashcards f
                     LEFT JOIN items i ON i.id = f.item_id
                     WHERE f.is_suspended = 0
                       AND (?1 IS NULL OR f.item_id = ?1)
                     ORDER BY f.due_date ASC, f.updated_at DESC
                     LIMIT 50001",
                )
                .map_err(|err| AppError::from_sqlite("Error preparando exportación Anki", err))?;
            let mut rows = stmt
                .query(rusqlite::params![filter_item_id])
                .map_err(|err| AppError::from_sqlite("Error leyendo flashcards para Anki", err))?;

            let mut count = 0usize;
            while let Some(r) = rows
                .next()
                .map_err(|err| AppError::from_sqlite("Error procesando flashcards para Anki", err))?
            {
                count = count.saturating_add(1);
                if count > MAX_ANKI_EXPORT_CARDS {
                    return Err(AppError::validation(
                        "La exportación excede el límite máximo de flashcards por archivo.",
                    ));
                }
                let card = DbAnkiCardRow {
                    card_type: r
                        .get(0)
                        .map_err(|err| AppError::from_sqlite("Error leyendo tipo de flashcard", err))?,
                    front_markdown: r
                        .get(1)
                        .map_err(|err| AppError::from_sqlite("Error leyendo anverso de flashcard", err))?,
                    back_markdown: r
                        .get(2)
                        .map_err(|err| AppError::from_sqlite("Error leyendo reverso de flashcard", err))?,
                    source_quote: r
                        .get(3)
                        .map_err(|err| AppError::from_sqlite("Error leyendo cita de flashcard", err))?,
                    page_number: r
                        .get(4)
                        .map_err(|err| AppError::from_sqlite("Error leyendo página de flashcard", err))?,
                    item_title: r
                        .get(5)
                        .map_err(|err| AppError::from_sqlite("Error leyendo título de libro", err))?,
                    item_author: r
                        .get(6)
                        .map_err(|err| AppError::from_sqlite("Error leyendo autor de libro", err))?,
                    item_file_format: r
                        .get(7)
                        .map_err(|err| AppError::from_sqlite("Error leyendo formato de libro", err))?,
                };
                let line = format_anki_tsv_line(&card);
                let line_bytes = line
                    .len()
                    .checked_add(1)
                    .ok_or_else(|| AppError::validation("El archivo TSV excede el tamaño máximo."))?;
                total_bytes = total_bytes
                    .checked_add(line_bytes)
                    .ok_or_else(|| AppError::validation("El archivo TSV excede el tamaño máximo."))?;
                if total_bytes > MAX_SINGLE_EXPORT_BYTES {
                    return Err(AppError::validation(
                        "El archivo TSV excede el tamaño máximo permitido para exportación (16 MB).",
                    ));
                }
                writer
                    .write_all(line.as_bytes())
                    .and_then(|_| writer.write_all(b"\n"))
                    .map_err(|_| AppError::io("No se pudo escribir el archivo TSV exportado."))?;
            }
            Ok(count)
        })?;

        if exported_count == 0 {
            return Err(AppError::validation(
                "No hay flashcards activas para exportar.",
            ));
        }

        let tmp_file = writer
            .into_inner()
            .map_err(|_| AppError::io("No se pudo vaciar el búfer del archivo TSV."))?;
        tmp_file
            .sync_all()
            .map_err(|_| AppError::io("No se pudo confirmar la escritura del archivo TSV."))?;
        drop(tmp_file);

        ensure_not_symlink(&parent).map_err(AppError::validation)?;
        ensure_not_symlink(&resolved).map_err(AppError::validation)?;
        retry_fs_op(|| fs::rename(&tmp_path, &resolved))
            .map_err(|_| AppError::io("No se pudo guardar el archivo TSV exportado."))?;

        Ok(exported_count)
    })();

    if stream_res.is_err() {
        let _ = retry_fs_op(|| fs::remove_file(&tmp_path));
    }
    let exported_count = stream_res?;

    Ok(AnkiExportReport {
        path: strip_windows_verbatim_prefix(&resolved),
        exported_count,
    })
}

pub async fn export_anki_tsv_from_db_service(
    app: tauri::AppHandle,
    pool: DbState,
    item_id: Option<String>,
    suggested_filename: Option<String>,
) -> Result<Option<AnkiExportReport>, AppError> {
    let filter_item_id = item_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref iid) = filter_item_id {
        validate_item_id(iid).map_err(AppError::validation)?;
    }

    let check_id = filter_item_id.clone();
    let has_cards: bool = pool
        .run_read(move |conn| {
            conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM flashcards WHERE is_suspended = 0 AND (?1 IS NULL OR item_id = ?1))",
                rusqlite::params![check_id],
                |r| r.get::<_, i64>(0),
            )
            .map(|v| v != 0)
            .map_err(|err| AppError::from_sqlite("Error verificando flashcards", err))
        })
        .await?;
    if !has_cards {
        return Ok(None);
    }

    let safe_name = sanitize_tsv_filename(
        suggested_filename
            .as_deref()
            .unwrap_or("librory-flashcards.tsv"),
    );

    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("Exportar flashcards para Anki (.tsv)")
            .set_file_name(&safe_name)
            .add_filter("Anki TSV", &["tsv", "txt"])
            .blocking_save_file();

        let Some(file_path) = picked else {
            return Ok(None);
        };
        let target_path = file_path.into_path().map_err(|_| {
            AppError::validation("La ruta seleccionada no es una ruta local válida.")
        })?;

        let report = export_anki_tsv_from_db(&pool, filter_item_id.as_deref(), &target_path)?;
        Ok(Some(report))
    })
    .await
    .map_err(|_| AppError::internal("Error interno durante la exportación a Anki."))?
}

pub async fn export_markdown_file_service(
    app: tauri::AppHandle,
    suggested_filename: String,
    content: String,
) -> Result<Option<String>, String> {
    if content.len() > MAX_SINGLE_EXPORT_BYTES {
        return Err(
            "La nota excede el tamaño máximo permitido para exportación (16 MB).".to_string(),
        );
    }
    let safe_name = sanitize_filename(&suggested_filename);

    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("Exportar nota Markdown")
            .set_file_name(&safe_name)
            .add_filter("Markdown", &["md"])
            .blocking_save_file();

        let Some(file_path) = picked else {
            return Ok(None);
        };
        let target_path = file_path
            .into_path()
            .map_err(|_| "La ruta seleccionada no es una ruta local válida.".to_string())?;

        let written = write_single_markdown_checked(&target_path, &content)?;
        Ok(Some(written))
    })
    .await
    .map_err(|_| "Error interno durante la exportación Markdown.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn sanitizes_filenames_reserved_names_and_folder_traversal() {
        assert_eq!(sanitize_filename("Mi: Nota / Clave?"), "Mi Nota Clave.md");
        assert_eq!(sanitize_filename("   ...  "), "Nota sin titulo.md");
        assert_eq!(sanitize_filename("Resumen.md"), "Resumen.md");
        assert_eq!(sanitize_filename("CON"), "_CON.md");
        assert_eq!(sanitize_filename("nul.MD"), "_nul.md");

        assert_eq!(
            sanitize_folder_segments("../secreto/../../Libros/AUX/Filosofía/."),
            vec![
                "secreto".to_string(),
                "Libros".to_string(),
                "_AUX".to_string(),
                "Filosofía".to_string(),
            ]
        );
        assert!(sanitize_folder_segments("..//./..").is_empty());

        let long_seg = format!("{}.trailing", "a".repeat(79));
        let segs = sanitize_folder_segments(&long_seg);
        assert_eq!(segs.len(), 1);
        assert!(!segs[0].ends_with('.'));
    }

    #[test]
    fn exports_obsidian_vault_from_db_rewriting_sanitized_wikilinks() {
        let unique_dir =
            std::env::temp_dir().join(format!("librory_vault_db_test_{}", uuid::Uuid::new_v4()));
        let sub = unique_dir.join("Lecturas").join("2026");
        fs::create_dir_all(&sub).unwrap();
        let preexisting = sub.join("Ideas.md");
        fs::write(&preexisting, "# Pre-existing user note").unwrap();

        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('item-1', 'Sistemas', 'A. Autor', 'books/item-1.pdf', 'pdf')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO notes (id, title, content, folder, tags_json, item_id, is_pinned, created_at, updated_at)
                 VALUES ('n1', 'C++: Guía / 1', 'Ver [[Ideas#Resumen]] y `[[C++: Guía / 1]]`.', 'Lecturas/2026', '[\"rust\"]', 'item-1', 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'),
                        ('n2', 'Ideas', 'Volver a [[C++: Guía / 1|la guía]] y [[C++: Guía / 1#Intro]].', 'Lecturas/2026', '[]', NULL, 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        let report = export_obsidian_vault_from_db(&pool, &unique_dir).expect("db vault export");
        assert_eq!(report.exported_count, 2);

        // Preexisting file untouched; "Ideas" got collision suffix "Ideas (2).md"
        assert_eq!(
            fs::read_to_string(&preexisting).unwrap(),
            "# Pre-existing user note"
        );
        let n1_md = fs::read_to_string(sub.join("C++ Guía 1.md")).unwrap();
        assert!(n1_md.contains("[[Ideas (2)#Resumen|Ideas]]"));
        assert!(n1_md.contains("`[[C++: Guía / 1]]`")); // inline code untouched!
        assert!(n1_md.contains("book: \"Sistemas\""));

        let n2_md = fs::read_to_string(sub.join("Ideas (2).md")).unwrap();
        assert!(n2_md.contains("[[C++ Guía 1|la guía]]"));
        assert!(n2_md.contains("[[C++ Guía 1#Intro|C++: Guía / 1]]"));

        let _ = fs::remove_dir_all(&unique_dir);
    }

    #[test]
    fn exports_anki_tsv_from_db_with_mixed_notetypes_quotes_and_units() {
        let unique_dir =
            std::env::temp_dir().join(format!("librory_anki_db_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&unique_dir).unwrap();
        let target = unique_dir.join("cards");

        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('b-epub', 'Libro EPUB', 'Autor E', 'books/b-epub.epub', 'epub'),
                        ('b-pdf', 'Paper PDF', 'Autor P', 'books/b-pdf.pdf', 'pdf')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO flashcards (id, item_id, card_type, front_markdown, back_markdown, source_quote, page_number, state, due_date, interval_days, ease_factor, repetitions, lapses, is_suspended)
                 VALUES ('f1', 'b-epub', 'qa', '**¿Qué es X?**', 'Es **Y**.\r\nSegunda\tlínea <tag>', 'Cita de prueba en libro', 4, 'new', '2026-12-10', 0, 2.5, 0, 0, 0),
                        ('f2', 'b-pdf', 'cloze', 'El {{algoritmo}} escala **O(n)**.', '', 'El algoritmo escala O(n).', 12, 'new', '2026-12-10', 0, 2.5, 0, 0, 0),
                        ('f3', 'b-pdf', 'qa', 'Suspendida', 'No exportar', '', 1, 'new', '2026-12-10', 0, 2.5, 0, 0, 1)",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        let report = export_anki_tsv_from_db(&pool, None, &target).expect("anki db export");
        assert_eq!(report.exported_count, 2);
        assert!(report.path.ends_with(".tsv"));

        let written = fs::read_to_string(Path::new(&report.path)).unwrap();
        let lines: Vec<&str> = written.lines().collect();
        assert_eq!(lines[0], "#separator:tab");
        assert_eq!(lines[2], "#notetype column:1");
        assert_eq!(lines[3], "#tags column:4");
        assert_eq!(lines.len(), 6);

        let cols_f1: Vec<&str> = lines[4].split('\t').collect();
        assert_eq!(cols_f1.len(), 4);
        assert_eq!(cols_f1[0], "Basic");
        assert_eq!(cols_f1[1], "<strong>¿Qué es X?</strong>");
        assert!(cols_f1[2].contains("<strong>Y</strong>.<br>Segunda"));
        assert!(cols_f1[2].contains("&lt;tag&gt;"));
        assert!(cols_f1[2].contains("<blockquote>Cita de prueba en libro</blockquote>"));
        assert!(cols_f1[2].contains("cap. 4"));
        assert!(cols_f1[3].contains("librory::qa book::libro_epub"));

        let cols_f2: Vec<&str> = lines[5].split('\t').collect();
        assert_eq!(cols_f2[0], "Cloze");
        assert!(cols_f2[1].contains("{{c1::algoritmo}}"));
        assert!(cols_f2[2].contains("pág. 12"));

        let _ = fs::remove_dir_all(&unique_dir);
    }

    #[test]
    fn sanitizes_multibyte_unicode_and_emoji_filenames_without_panicking() {
        assert_eq!(sanitize_filename("Café 1"), "Café 1.md");
        assert_eq!(sanitize_filename("Año 2"), "Año 2.md");
        assert_eq!(sanitize_filename("Resumen 📚"), "Resumen 📚.md");
        assert_eq!(sanitize_filename("Nota nº 1"), "Nota nº 1.md");
        assert_eq!(sanitize_filename("Café 1.MD"), "Café 1.md");
        assert_eq!(sanitize_filename("Índ"), "Índ.md");
    }

    #[test]
    fn rejects_unc_and_ads_export_targets() {
        assert!(write_single_markdown_checked(Path::new(r"\\attacker\share\x.md"), "hi").is_err());
        assert!(write_single_markdown_checked(Path::new(r"C:\tmp\file.exe:.md"), "hi").is_err());
        assert!(write_single_tsv_checked(Path::new(r"\\attacker\share\x.tsv"), "hi").is_err());
        assert!(write_single_tsv_checked(Path::new(r"C:\tmp\file.exe:.tsv"), "hi").is_err());
    }

    #[test]
    fn escapes_unicode_line_separators_in_yaml_and_sanitizes_anki_card_type() {
        let escaped = escape_yaml_string("a\u{0085}b\u{2028}c\u{2029}d\r\ne\tf\"\\g\x07");
        assert_eq!(escaped, "\"a b c d\\ne f\\\"\\\\g\"");

        let rows = vec![DbAnkiCardRow {
            card_type: "evil\tinjected\n#tag".to_string(),
            front_markdown: "Pregunta".to_string(),
            back_markdown: "Respuesta".to_string(),
            source_quote: String::new(),
            page_number: None,
            item_title: Some("Libro".to_string()),
            item_author: None,
            item_file_format: Some("pdf".to_string()),
        }];
        let tsv = build_anki_tsv_from_rows(&rows);
        let lines: Vec<&str> = tsv.lines().collect();
        assert_eq!(lines.len(), 5);
        let cols: Vec<&str> = lines[4].split('\t').collect();
        assert_eq!(cols.len(), 4);
        assert_eq!(cols[0], "Basic");
        assert_eq!(cols[3], "librory librory::qa book::libro");
    }

    #[test]
    fn sanitizes_anki_tsv_filenames_and_reserved_names() {
        assert_eq!(
            sanitize_tsv_filename("Mazo: Repaso / 2026?"),
            "Mazo Repaso 2026.tsv"
        );
        assert_eq!(sanitize_tsv_filename("   ...  "), "librory-flashcards.tsv");
        assert_eq!(sanitize_tsv_filename("cards.tsv"), "cards.tsv");
        assert_eq!(sanitize_tsv_filename("cards.TXT"), "cards.tsv");
        assert_eq!(sanitize_tsv_filename("CON"), "_CON.tsv");
    }
}
