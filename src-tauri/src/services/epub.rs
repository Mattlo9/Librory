use crate::db::dto::BookContentSectionInput;
use crate::db::repos::{
    clean_book_content_text, clean_bounded_text, MAX_BOOK_CONTENT_SECTION_CHARS,
    MAX_BOOK_CONTENT_TOTAL_BYTES,
};
use crate::error::AppError;
use crate::services::storage::{
    file_mtime_nanos, normalize_path_cache_key, validate_stored_book_for_open,
};
use crate::validation::{
    ensure_not_symlink, ensure_within_dir, validate_book_relative_path, validate_epub_magic,
};
use quick_xml::escape::resolve_predefined_entity;
use quick_xml::events::Event;
use quick_xml::reader::Reader;
use quick_xml::XmlVersion;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use zip::ZipArchive;

pub const MAX_EPUB_ZIP_ENTRIES: usize = 4_000;
pub const MAX_EPUB_XML_BYTES: usize = 4 * 1024 * 1024; // 4 MiB
pub const MAX_EPUB_CHAPTER_BYTES: usize = 8 * 1024 * 1024; // 8 MiB
pub const MAX_EPUB_ASSET_BYTES: usize = 15 * 1024 * 1024; // 15 MiB
pub const MAX_EPUB_SPINE_CHAPTERS: usize = 2_000;
pub const MAX_EPUB_TOC_DEPTH: usize = 16;
pub const MAX_EPUB_TOC_ENTRIES: usize = 5_000;
const MAX_EPUB_INDEX_DECOMPRESSED_BYTES: usize = 128 * 1024 * 1024; // 128 MiB
const MAX_EPUB_HEADING_SCAN_BYTES: usize = 16 * 1024 * 1024; // 16 MiB
const EPUB_HEADING_PREFIX_BYTES: usize = 8192;
const MAX_HTML_XML_EVENTS: usize = 250_000;
const MAX_EPUB_DECOMPRESSION_RATIO: u64 = 120;
const RATIO_EXEMPT_BYTES: u64 = 64 * 1024;
const BOMB_CHECK_MIN_UNCOMPRESSED_BYTES: u64 = 1024 * 1024; // 1 MiB
const EPUB_SESSION_CACHE_CAPACITY: usize = 6;
const MAX_EPUB_ASSET_CACHE_BYTES: usize = 24 * 1024 * 1024; // 24 MiB
const COVER_MIME_PROBE_BYTES: usize = 16;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct EpubMetadataReport {
    pub title: Option<String>,
    pub author: Option<String>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub publication_year: Option<i64>,
    #[cfg_attr(test, ts(type = "number"))]
    pub page_count: i64,
    pub has_cover: bool,
    pub cover_mime_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct EpubChapterSummary {
    #[cfg_attr(test, ts(type = "number"))]
    pub index: i64,
    pub zip_path: String,
    pub title: String,
    pub is_html: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct EpubTocEntry {
    pub id: String,
    pub label: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub chapter_index: i64,
    pub anchor_id: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub depth: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct EpubBookManifest {
    pub title: String,
    pub author: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub chapter_count: i64,
    pub chapters: Vec<EpubChapterSummary>,
    pub toc: Vec<EpubTocEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct EpubChapterPayload {
    #[cfg_attr(test, ts(type = "number"))]
    pub index: i64,
    pub zip_path: String,
    pub title: String,
    pub is_html: bool,
    pub raw_markup: String,
}

#[derive(Debug, Clone)]
struct ManifestItem {
    id: String,
    zip_path: String,
    media_type: String,
    properties: String,
}

#[derive(Debug, Clone)]
struct ParsedSpineChapter {
    index: i64,
    zip_path: String,
    media_type: String,
    is_html: bool,
    title: String,
    has_toc_title: bool,
}

#[derive(Debug, Clone, Copy)]
struct ParsePackageOptions {
    probe_cover_mime: bool,
    load_toc: bool,
    scan_chapter_headings: bool,
}

struct ParsedEpubPackage {
    title: Option<String>,
    author: Option<String>,
    publication_year: Option<i64>,
    chapters: Vec<ParsedSpineChapter>,
    toc: Vec<EpubTocEntry>,
    cover_zip_path: Option<String>,
    cover_mime_type: Option<String>,
}

struct CachedEpubSession {
    canonical_key: String,
    file_len: u64,
    mtime_nanos: Option<u128>,
    lookup: HashMap<String, String>,
    archive: Mutex<ZipArchive<File>>,
    package: Mutex<Option<Arc<ParsedEpubPackage>>>,
}

impl CachedEpubSession {
    fn get_or_parse_package(&self) -> Result<Arc<ParsedEpubPackage>, AppError> {
        {
            let guard = self.package.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(ref pkg) = *guard {
                return Ok(Arc::clone(pkg));
            }
        }
        let parsed = {
            let mut archive = self.archive.lock().unwrap_or_else(|p| p.into_inner());
            Arc::new(parse_epub_package(
                &mut archive,
                &self.lookup,
                ParsePackageOptions {
                    probe_cover_mime: false,
                    load_toc: true,
                    scan_chapter_headings: true,
                },
            )?)
        };
        let mut guard = self.package.lock().unwrap_or_else(|p| p.into_inner());
        let entry = guard.get_or_insert(parsed);
        Ok(Arc::clone(entry))
    }
}

struct AssetCacheEntry {
    file_len: u64,
    mtime_nanos: Option<u128>,
    mime: &'static str,
    bytes: Arc<[u8]>,
    last_used: u64,
}

struct AssetByteCache {
    max_bytes: usize,
    total_bytes: usize,
    tick: u64,
    entries: HashMap<(String, String), AssetCacheEntry>,
}

impl AssetByteCache {
    fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes,
            total_bytes: 0,
            tick: 0,
            entries: HashMap::new(),
        }
    }

    fn get(
        &mut self,
        session_key: &str,
        zip_key: &str,
        file_len: u64,
        mtime_nanos: Option<u128>,
    ) -> Option<(Arc<[u8]>, &'static str)> {
        let key = (session_key.to_string(), zip_key.to_string());
        let entry = self.entries.get_mut(&key)?;
        if entry.file_len != file_len || entry.mtime_nanos != mtime_nanos {
            let removed = self.entries.remove(&key)?;
            self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
            return None;
        }
        self.tick = self.tick.wrapping_add(1);
        entry.last_used = self.tick;
        Some((Arc::clone(&entry.bytes), entry.mime))
    }

    fn insert(
        &mut self,
        session_key: &str,
        zip_key: &str,
        file_len: u64,
        mtime_nanos: Option<u128>,
        mime: &'static str,
        bytes: Arc<[u8]>,
    ) {
        let len = bytes.len();
        if len > self.max_bytes {
            return;
        }
        let key = (session_key.to_string(), zip_key.to_string());
        if let Some(prev) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes.len());
        }
        while self.total_bytes.saturating_add(len) > self.max_bytes {
            let Some(lru_key) = self
                .entries
                .iter()
                .min_by_key(|(_, v)| v.last_used)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(evicted) = self.entries.remove(&lru_key) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.bytes.len());
            }
        }
        self.tick = self.tick.wrapping_add(1);
        self.total_bytes = self.total_bytes.saturating_add(len);
        self.entries.insert(
            key,
            AssetCacheEntry {
                file_len,
                mtime_nanos,
                mime,
                bytes,
                last_used: self.tick,
            },
        );
    }

    fn purge_session(&mut self, session_key: &str) {
        let mut freed = 0usize;
        self.entries.retain(|(sk, _), v| {
            if sk == session_key {
                freed = freed.saturating_add(v.bytes.len());
                false
            } else {
                true
            }
        });
        self.total_bytes = self.total_bytes.saturating_sub(freed);
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
    }
}

struct EpubSessionCache {
    sessions: Vec<Arc<CachedEpubSession>>,
    assets: AssetByteCache,
}

impl EpubSessionCache {
    fn new() -> Self {
        Self {
            sessions: Vec::with_capacity(EPUB_SESSION_CACHE_CAPACITY),
            assets: AssetByteCache::new(MAX_EPUB_ASSET_CACHE_BYTES),
        }
    }

    fn get_session(
        &mut self,
        canonical_key: &str,
        file_len: u64,
        mtime_nanos: Option<u128>,
    ) -> Option<Arc<CachedEpubSession>> {
        let pos = self
            .sessions
            .iter()
            .position(|s| s.canonical_key == canonical_key)?;
        let matches = {
            let s = &self.sessions[pos];
            s.file_len == file_len && s.mtime_nanos == mtime_nanos
        };
        if !matches {
            let removed = self.sessions.remove(pos);
            self.assets.purge_session(&removed.canonical_key);
            return None;
        }
        let session = self.sessions.remove(pos);
        let cloned = Arc::clone(&session);
        self.sessions.push(session);
        Some(cloned)
    }

    fn insert_session(&mut self, session: Arc<CachedEpubSession>) {
        if let Some(pos) = self
            .sessions
            .iter()
            .position(|s| s.canonical_key == session.canonical_key)
        {
            let prev = self.sessions.remove(pos);
            if prev.file_len != session.file_len || prev.mtime_nanos != session.mtime_nanos {
                self.assets.purge_session(&prev.canonical_key);
            }
        }
        while self.sessions.len() >= EPUB_SESSION_CACHE_CAPACITY {
            let evicted = self.sessions.remove(0);
            self.assets.purge_session(&evicted.canonical_key);
        }
        self.sessions.push(session);
    }

    fn evict_matching(&mut self, raw_key: &str, canonical_key: Option<&str>) {
        let mut evicted_keys: Vec<String> = Vec::new();
        self.sessions.retain(|s| {
            let hit =
                s.canonical_key == raw_key || canonical_key.is_some_and(|ck| s.canonical_key == ck);
            if hit {
                evicted_keys.push(s.canonical_key.clone());
                false
            } else {
                true
            }
        });
        for k in evicted_keys {
            self.assets.purge_session(&k);
        }
        self.assets.purge_session(raw_key);
        if let Some(ck) = canonical_key {
            if ck != raw_key {
                self.assets.purge_session(ck);
            }
        }
    }

    fn clear(&mut self) {
        self.sessions.clear();
        self.assets.clear();
    }
}

static EPUB_SESSION_CACHE: OnceLock<Mutex<EpubSessionCache>> = OnceLock::new();

fn epub_session_cache() -> &'static Mutex<EpubSessionCache> {
    EPUB_SESSION_CACHE.get_or_init(|| Mutex::new(EpubSessionCache::new()))
}

/// Evicts any cached EPUB archive handle and raster assets for `path` (call before delete/rename on Windows).
pub fn evict_cached_book(path: &Path) {
    let raw_key = normalize_path_cache_key(path);
    let canonical_key = fs::canonicalize(path)
        .ok()
        .map(|p| normalize_path_cache_key(&p));
    let mut cache = epub_session_cache()
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    cache.evict_matching(&raw_key, canonical_key.as_deref());
}

/// Evicts all cached EPUB archive handles and raster assets (call before full-library restore swaps).
pub fn evict_all_cached_books() {
    let mut cache = epub_session_cache()
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    cache.clear();
}

fn extract_year_from_date_str(raw: &str) -> Option<i64> {
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i - start == 4 {
                if let Ok(year) = raw[start..i].parse::<i64>() {
                    if (1000..=2100).contains(&year) {
                        return Some(year);
                    }
                }
            }
        } else {
            i += 1;
        }
    }
    None
}

fn percent_decode_href(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                let b = ((hi << 4) | lo) as u8;
                if b != 0 {
                    out.push(b);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_string())
}

fn split_href(href: &str) -> (&str, Option<String>) {
    let (before_hash, hash) = match href.split_once('#') {
        Some((p, h)) => {
            let clean = percent_decode_href(h.trim());
            (p, if clean.is_empty() { None } else { Some(clean) })
        }
        None => (href, None),
    };
    let path_part = match before_hash.split_once('?') {
        Some((p, _)) => p,
        None => before_hash,
    };
    (path_part, hash)
}

fn normalize_zip_key(path: &str) -> String {
    let replaced = path.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in replaced.trim_start_matches('/').split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            let _ = parts.pop();
        } else {
            parts.push(seg);
        }
    }
    parts.join("/").to_lowercase()
}

fn resolve_zip_relative_path(base_file_path: &str, href: &str) -> Result<String, AppError> {
    let (path_part, _) = split_href(href);
    let decoded = percent_decode_href(path_part).replace('\\', "/");
    let normalized_base = base_file_path.replace('\\', "/");
    let trimmed_base = normalized_base.trim_start_matches('/');
    if decoded.is_empty() && !trimmed_base.is_empty() {
        let mut self_parts: Vec<String> = Vec::new();
        for seg in trimmed_base.split('/') {
            if seg.is_empty() || seg == "." {
                continue;
            }
            if seg == ".." {
                if self_parts.pop().is_none() {
                    return Err(AppError::validation(
                        "Ruta interna de EPUB escapa de la raíz del archivo.",
                    ));
                }
            } else {
                if seg.contains('\0') {
                    return Err(AppError::validation(
                        "Ruta interna de EPUB contiene caracteres prohibidos.",
                    ));
                }
                self_parts.push(seg.to_string());
            }
        }
        return Ok(self_parts.join("/"));
    }
    let mut base_parts: Vec<String> = if decoded.starts_with('/') {
        Vec::new()
    } else {
        match trimmed_base.rfind('/') {
            Some(idx) => trimmed_base[..idx]
                .split('/')
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect(),
            None => Vec::new(),
        }
    };

    for seg in decoded.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if base_parts.pop().is_none() {
                return Err(AppError::validation(
                    "Ruta interna de EPUB escapa de la raíz del archivo.",
                ));
            }
        } else {
            if seg.contains('\0') {
                return Err(AppError::validation(
                    "Ruta interna de EPUB contiene caracteres prohibidos.",
                ));
            }
            base_parts.push(seg.to_string());
        }
    }

    Ok(base_parts.join("/"))
}

fn validate_direct_zip_path(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim().trim_start_matches('/');
    if trimmed.is_empty()
        || trimmed.contains('\0')
        || trimmed.contains('\\')
        || trimmed.split('/').any(|seg| seg == ".." || seg == ".")
    {
        return Err(AppError::validation("Ruta interna de EPUB no permitida."));
    }
    Ok(trimmed.to_string())
}

fn build_zip_lookup(archive: &mut ZipArchive<File>) -> Result<HashMap<String, String>, AppError> {
    let len = archive.len();
    if len > MAX_EPUB_ZIP_ENTRIES {
        return Err(AppError::validation(
            "El archivo EPUB supera el número máximo de entradas permitidas.",
        ));
    }
    let mut map = HashMap::with_capacity(len);
    for idx in 0..len {
        let entry = archive
            .by_index(idx)
            .map_err(|_| AppError::io("No se pudo inspeccionar el archivo EPUB."))?;
        let Ok(name) = entry.name() else {
            continue;
        };
        let owned = name.to_string();
        if owned.ends_with('/') {
            continue;
        }
        let norm = normalize_zip_key(&owned);
        if !norm.is_empty() && !map.contains_key(&norm) {
            map.insert(norm, owned);
        }
    }
    Ok(map)
}

fn read_zip_entry_bounded(
    archive: &mut ZipArchive<File>,
    lookup: &HashMap<String, String>,
    zip_path: &str,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, AppError> {
    let key = normalize_zip_key(zip_path);
    let Some(actual_name) = lookup.get(&key) else {
        return Ok(None);
    };

    let mut file = archive
        .by_name(actual_name)
        .map_err(|_| AppError::io("Error abriendo entrada interna del EPUB."))?;

    let declared_uncompressed = file.size();
    let compressed = file.compressed_size();
    if declared_uncompressed > max_bytes as u64 {
        return Err(AppError::validation(
            "Una entrada interna del EPUB excede el límite de tamaño seguro.",
        ));
    }
    if declared_uncompressed > RATIO_EXEMPT_BYTES {
        let denom = compressed.max(1);
        if declared_uncompressed / denom > MAX_EPUB_DECOMPRESSION_RATIO {
            return Err(AppError::validation(
                "Relación de compresión sospechosa detectada en el archivo EPUB.",
            ));
        }
    }

    let cap = (declared_uncompressed as usize)
        .min(max_bytes)
        .saturating_add(1);
    let mut bytes = Vec::with_capacity(cap);
    file.by_ref()
        .take((max_bytes as u64).saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|_| AppError::io("Error descomprimiendo contenido del EPUB."))?;
    if bytes.len() > max_bytes {
        return Err(AppError::validation(
            "El contenido descomprimido del EPUB supera el máximo permitido.",
        ));
    }
    if bytes.len() as u64 > RATIO_EXEMPT_BYTES {
        let denom = compressed.max(1);
        if (bytes.len() as u64) / denom > MAX_EPUB_DECOMPRESSION_RATIO {
            return Err(AppError::validation(
                "Relación de compresión sospechosa detectada en el archivo EPUB.",
            ));
        }
    }

    Ok(Some(bytes))
}

fn read_zip_entry_prefix_bounded(
    archive: &mut ZipArchive<File>,
    lookup: &HashMap<String, String>,
    zip_path: &str,
    max_uncompressed_bytes: usize,
    prefix_len: usize,
) -> Result<Option<Vec<u8>>, AppError> {
    let key = normalize_zip_key(zip_path);
    let Some(actual_name) = lookup.get(&key) else {
        return Ok(None);
    };

    let mut file = archive
        .by_name(actual_name)
        .map_err(|_| AppError::io("Error abriendo entrada interna del EPUB."))?;

    let declared_uncompressed = file.size();
    let compressed = file.compressed_size();
    if declared_uncompressed > max_uncompressed_bytes as u64 {
        return Err(AppError::validation(
            "Una entrada interna del EPUB excede el límite de tamaño seguro.",
        ));
    }
    if declared_uncompressed > RATIO_EXEMPT_BYTES {
        let denom = compressed.max(1);
        if declared_uncompressed / denom > MAX_EPUB_DECOMPRESSION_RATIO {
            return Err(AppError::validation(
                "Relación de compresión sospechosa detectada en el archivo EPUB.",
            ));
        }
    }

    let mut bytes = Vec::with_capacity(prefix_len);
    file.by_ref()
        .take(prefix_len as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| AppError::io("Error descomprimiendo cabecera de portada del EPUB."))?;
    Ok(Some(bytes))
}

fn is_raster_extension_or_mime(path: &str, media_type: &str) -> bool {
    let mt = media_type.to_ascii_lowercase();
    let lower = path.to_ascii_lowercase();
    if mt.contains("svg") || lower.ends_with(".svg") || lower.ends_with(".svgz") {
        return false;
    }
    if matches!(
        mt.as_str(),
        "image/jpeg" | "image/jpg" | "image/png" | "image/webp" | "image/gif" | "image/avif"
    ) {
        return true;
    }
    lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".png")
        || lower.ends_with(".webp")
        || lower.ends_with(".gif")
        || lower.ends_with(".avif")
}

pub fn detect_raster_mime_from_bytes(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis")
    {
        return Some("image/avif");
    }
    None
}

/// Strictly sorted HTML4 Latin-1 & typographic named entity table for binary search.
const HTML4_NAMED_ENTITIES: &[(&str, &str)] = &[
    ("AElig", "\u{00C6}"),
    ("Aacute", "\u{00C1}"),
    ("Acirc", "\u{00C2}"),
    ("Agrave", "\u{00C0}"),
    ("Alpha", "\u{0391}"),
    ("Aring", "\u{00C5}"),
    ("Atilde", "\u{00C3}"),
    ("Auml", "\u{00C4}"),
    ("Beta", "\u{0392}"),
    ("Ccedil", "\u{00C7}"),
    ("Chi", "\u{03A7}"),
    ("Dagger", "\u{2021}"),
    ("Delta", "\u{0394}"),
    ("ETH", "\u{00D0}"),
    ("Eacute", "\u{00C9}"),
    ("Ecirc", "\u{00CA}"),
    ("Egrave", "\u{00C8}"),
    ("Epsilon", "\u{0395}"),
    ("Eta", "\u{0397}"),
    ("Euml", "\u{00CB}"),
    ("Gamma", "\u{0393}"),
    ("Iacute", "\u{00CD}"),
    ("Icirc", "\u{00CE}"),
    ("Igrave", "\u{00CC}"),
    ("Iota", "\u{0399}"),
    ("Iuml", "\u{00CF}"),
    ("Kappa", "\u{039A}"),
    ("Lambda", "\u{039B}"),
    ("Mu", "\u{039C}"),
    ("Ntilde", "\u{00D1}"),
    ("Nu", "\u{039D}"),
    ("OElig", "\u{0152}"),
    ("Oacute", "\u{00D3}"),
    ("Ocirc", "\u{00D4}"),
    ("Ograve", "\u{00D2}"),
    ("Omega", "\u{03A9}"),
    ("Omicron", "\u{039F}"),
    ("Oslash", "\u{00D8}"),
    ("Otilde", "\u{00D5}"),
    ("Ouml", "\u{00D6}"),
    ("Phi", "\u{03A6}"),
    ("Pi", "\u{03A0}"),
    ("Prime", "\u{2033}"),
    ("Psi", "\u{03A8}"),
    ("Rho", "\u{03A1}"),
    ("Scaron", "\u{0160}"),
    ("Sigma", "\u{03A3}"),
    ("THORN", "\u{00DE}"),
    ("Tau", "\u{03A4}"),
    ("Theta", "\u{0398}"),
    ("Uacute", "\u{00DA}"),
    ("Ucirc", "\u{00DB}"),
    ("Ugrave", "\u{00D9}"),
    ("Upsilon", "\u{03A5}"),
    ("Uuml", "\u{00DC}"),
    ("Xi", "\u{039E}"),
    ("Yacute", "\u{00DD}"),
    ("Yuml", "\u{0178}"),
    ("Zeta", "\u{0396}"),
    ("aacute", "\u{00E1}"),
    ("acirc", "\u{00E2}"),
    ("acute", "\u{00B4}"),
    ("aelig", "\u{00E6}"),
    ("agrave", "\u{00E0}"),
    ("alpha", "\u{03B1}"),
    ("aring", "\u{00E5}"),
    ("atilde", "\u{00E3}"),
    ("auml", "\u{00E4}"),
    ("bdquo", "\u{201E}"),
    ("beta", "\u{03B2}"),
    ("brvbar", "\u{00A6}"),
    ("bull", "\u{2022}"),
    ("ccedil", "\u{00E7}"),
    ("cedil", "\u{00B8}"),
    ("cent", "\u{00A2}"),
    ("chi", "\u{03C7}"),
    ("circ", "\u{02C6}"),
    ("copy", "\u{00A9}"),
    ("curren", "\u{00A4}"),
    ("dagger", "\u{2020}"),
    ("darr", "\u{2193}"),
    ("deg", "\u{00B0}"),
    ("delta", "\u{03B4}"),
    ("divide", "\u{00F7}"),
    ("eacute", "\u{00E9}"),
    ("ecirc", "\u{00EA}"),
    ("egrave", "\u{00E8}"),
    ("emsp", " "),
    ("ensp", " "),
    ("epsilon", "\u{03B5}"),
    ("equiv", "\u{2261}"),
    ("eta", "\u{03B7}"),
    ("eth", "\u{00F0}"),
    ("euml", "\u{00EB}"),
    ("euro", "\u{20AC}"),
    ("frac12", "\u{00BD}"),
    ("frac14", "\u{00BC}"),
    ("frac34", "\u{00BE}"),
    ("gamma", "\u{03B3}"),
    ("ge", "\u{2265}"),
    ("harr", "\u{2194}"),
    ("hellip", "\u{2026}"),
    ("iacute", "\u{00ED}"),
    ("icirc", "\u{00EE}"),
    ("iexcl", "\u{00A1}"),
    ("igrave", "\u{00EC}"),
    ("infin", "\u{221E}"),
    ("iota", "\u{03B9}"),
    ("iquest", "\u{00BF}"),
    ("iuml", "\u{00EF}"),
    ("kappa", "\u{03BA}"),
    ("lambda", "\u{03BB}"),
    ("laquo", "\u{00AB}"),
    ("larr", "\u{2190}"),
    ("ldquo", "\u{201C}"),
    ("le", "\u{2264}"),
    ("lsaquo", "\u{2039}"),
    ("lsquo", "\u{2018}"),
    ("macr", "\u{00AF}"),
    ("mdash", "\u{2014}"),
    ("micro", "\u{00B5}"),
    ("middot", "\u{00B7}"),
    ("minus", "\u{2212}"),
    ("mu", "\u{03BC}"),
    ("nbsp", " "),
    ("ndash", "\u{2013}"),
    ("ne", "\u{2260}"),
    ("not", "\u{00AC}"),
    ("ntilde", "\u{00F1}"),
    ("nu", "\u{03BD}"),
    ("oacute", "\u{00F3}"),
    ("ocirc", "\u{00F4}"),
    ("oelig", "\u{0153}"),
    ("ograve", "\u{00F2}"),
    ("omega", "\u{03C9}"),
    ("omicron", "\u{03BF}"),
    ("ordf", "\u{00AA}"),
    ("ordm", "\u{00BA}"),
    ("oslash", "\u{00F8}"),
    ("otilde", "\u{00F5}"),
    ("ouml", "\u{00F6}"),
    ("para", "\u{00B6}"),
    ("permil", "\u{2030}"),
    ("phi", "\u{03C6}"),
    ("pi", "\u{03C0}"),
    ("plusmn", "\u{00B1}"),
    ("pound", "\u{00A3}"),
    ("prime", "\u{2032}"),
    ("psi", "\u{03C8}"),
    ("raquo", "\u{00BB}"),
    ("rarr", "\u{2192}"),
    ("rdquo", "\u{201D}"),
    ("reg", "\u{00AE}"),
    ("rho", "\u{03C1}"),
    ("rsaquo", "\u{203A}"),
    ("rsquo", "\u{2019}"),
    ("sbquo", "\u{201A}"),
    ("scaron", "\u{0161}"),
    ("sect", "\u{00A7}"),
    ("shy", "\u{00AD}"),
    ("sigma", "\u{03C3}"),
    ("sup1", "\u{00B9}"),
    ("sup2", "\u{00B2}"),
    ("sup3", "\u{00B3}"),
    ("szlig", "\u{00DF}"),
    ("tau", "\u{03C4}"),
    ("theta", "\u{03B8}"),
    ("thinsp", " "),
    ("thorn", "\u{00FE}"),
    ("tilde", "\u{02DC}"),
    ("times", "\u{00D7}"),
    ("trade", "\u{2122}"),
    ("uacute", "\u{00FA}"),
    ("uarr", "\u{2191}"),
    ("ucirc", "\u{00FB}"),
    ("ugrave", "\u{00F9}"),
    ("uml", "\u{00A8}"),
    ("upsilon", "\u{03C5}"),
    ("uuml", "\u{00FC}"),
    ("xi", "\u{03BE}"),
    ("yacute", "\u{00FD}"),
    ("yen", "\u{00A5}"),
    ("yuml", "\u{00FF}"),
    ("zeta", "\u{03B6}"),
];

pub(crate) fn decode_named_html_entity(name: &str) -> Option<&'static str> {
    if let Some(pre) = resolve_predefined_entity(name) {
        return Some(pre);
    }
    HTML4_NAMED_ENTITIES
        .binary_search_by_key(&name, |&(k, _)| k)
        .ok()
        .map(|idx| HTML4_NAMED_ENTITIES[idx].1)
}

fn push_ref_text(out: &mut String, r: &quick_xml::events::BytesRef<'_>) {
    if let Ok(Some(ch)) = r.resolve_char_ref() {
        out.push(ch);
        return;
    }
    if let Some(decoded) = decode_named_html_entity(r.as_ref()) {
        out.push_str(decoded);
    }
}

fn collapse_whitespace(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars));
    let mut prev_ws = true;
    let mut count = 0usize;
    for ch in raw.chars() {
        if ch == '\0' {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_ws && count < max_chars {
                out.push(' ');
                count += 1;
                prev_ws = true;
            }
        } else if count < max_chars {
            out.push(ch);
            count += 1;
            prev_ws = false;
        } else {
            break;
        }
    }
    while out.ends_with(' ') {
        out.pop();
    }
    out
}

struct OpenedEpubArchive {
    archive: ZipArchive<File>,
    lookup: HashMap<String, String>,
    file_len: u64,
    mtime_nanos: Option<u128>,
}

fn open_epub_archive_from_canonical(canonical: &Path) -> Result<OpenedEpubArchive, AppError> {
    let mut file =
        File::open(canonical).map_err(|_| AppError::not_found("Archivo EPUB no encontrado."))?;
    let meta = file
        .metadata()
        .map_err(|_| AppError::io("No se pudo inspeccionar el archivo EPUB."))?;
    let file_len = meta.len();
    let mtime_nanos = file_mtime_nanos(&meta);

    let mut header = [0u8; 4];
    file.read_exact(&mut header)
        .map_err(|_| AppError::validation("El archivo EPUB está dañado o incompleto."))?;
    if !validate_epub_magic(&header) {
        return Err(AppError::validation(
            "El archivo almacenado no tiene firma EPUB válida.",
        ));
    }
    file.rewind()
        .map_err(|_| AppError::io("No se pudo reiniciar lectura del EPUB."))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|_| AppError::validation("El archivo EPUB no es un contenedor ZIP válido."))?;
    let lookup = build_zip_lookup(&mut archive)?;
    Ok(OpenedEpubArchive {
        archive,
        lookup,
        file_len,
        mtime_nanos,
    })
}

fn resolve_validated_epub_canonical(
    books_dir: &Path,
    relative_path: &str,
) -> Result<PathBuf, AppError> {
    let (_stem, ext) = validate_book_relative_path(relative_path).map_err(AppError::validation)?;
    if ext != "epub" {
        return Err(AppError::validation("El recurso solicitado no es un EPUB."));
    }
    let candidate = books_dir.join(
        relative_path
            .strip_prefix("books/")
            .unwrap_or(relative_path),
    );
    ensure_not_symlink(&candidate).map_err(AppError::validation)?;
    ensure_within_dir(books_dir, &candidate).map_err(AppError::validation)
}

fn open_validated_epub_archive(
    books_dir: &Path,
    relative_path: &str,
) -> Result<(ZipArchive<File>, HashMap<String, String>), AppError> {
    let canonical = resolve_validated_epub_canonical(books_dir, relative_path)?;
    let opened = open_epub_archive_from_canonical(&canonical)?;
    Ok((opened.archive, opened.lookup))
}

fn get_or_open_cached_session_canonical(
    canonical: &Path,
) -> Result<Arc<CachedEpubSession>, AppError> {
    let canonical_key = normalize_path_cache_key(canonical);
    let meta =
        fs::symlink_metadata(canonical).map_err(|_| AppError::not_found("EPUB no encontrado."))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        evict_cached_book(canonical);
        return Err(AppError::validation("Ruta de EPUB no válida."));
    }
    let file_len = meta.len();
    let mtime_nanos = file_mtime_nanos(&meta);

    {
        let mut cache = epub_session_cache()
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if let Some(session) = cache.get_session(&canonical_key, file_len, mtime_nanos) {
            return Ok(session);
        }
    }

    let opened = open_epub_archive_from_canonical(canonical)?;
    let session = Arc::new(CachedEpubSession {
        canonical_key,
        file_len: opened.file_len,
        mtime_nanos: opened.mtime_nanos,
        lookup: opened.lookup,
        archive: Mutex::new(opened.archive),
        package: Mutex::new(None),
    });

    let mut cache = epub_session_cache()
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    cache.insert_session(Arc::clone(&session));
    Ok(session)
}

fn get_or_open_cached_session_in_books_dir(
    books_dir: &Path,
    relative_path: &str,
) -> Result<Arc<CachedEpubSession>, AppError> {
    let (stem, ext) = validate_book_relative_path(relative_path).map_err(AppError::validation)?;
    if ext != "epub" {
        return Err(AppError::validation("El recurso solicitado no es un EPUB."));
    }
    let candidate = books_dir.join(format!("{stem}.epub"));
    let meta = fs::symlink_metadata(&candidate)
        .map_err(|_| AppError::not_found("Archivo EPUB no encontrado."))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        evict_cached_book(&candidate);
        return Err(AppError::validation(
            "No se permiten enlaces simbólicos en esta operación.",
        ));
    }
    let candidate_key = normalize_path_cache_key(&candidate);
    let file_len = meta.len();
    let mtime_nanos = file_mtime_nanos(&meta);

    {
        let mut cache = epub_session_cache()
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if let Some(session) = cache.get_session(&candidate_key, file_len, mtime_nanos) {
            return Ok(session);
        }
    }

    let canonical =
        validate_stored_book_for_open(books_dir, relative_path).map_err(AppError::not_found)?;
    get_or_open_cached_session_canonical(&canonical)
}

fn find_container_opf_path(
    archive: &mut ZipArchive<File>,
    lookup: &HashMap<String, String>,
) -> Result<Option<String>, AppError> {
    let Some(container_bytes) = read_zip_entry_bounded(
        archive,
        lookup,
        "META-INF/container.xml",
        MAX_EPUB_XML_BYTES,
    )?
    else {
        return Ok(None);
    };
    let container_xml = String::from_utf8_lossy(&container_bytes);
    let mut reader = Reader::from_str(&container_xml);
    reader.config_mut().check_end_names = false;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.local_name().as_ref().eq_ignore_ascii_case("rootfile") {
                    for attr in e.attributes().flatten() {
                        if attr
                            .key
                            .local_name()
                            .as_ref()
                            .eq_ignore_ascii_case("full-path")
                        {
                            if let Ok(val) = attr.normalized_value(XmlVersion::Implicit1_0) {
                                let p = val.trim();
                                if !p.is_empty() {
                                    return Ok(Some(p.to_string()));
                                }
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => {
                return Err(AppError::validation(
                    "El archivo META-INF/container.xml del EPUB tiene XML inválido.",
                ));
            }
            _ => {}
        }
    }
    Ok(None)
}

/// Strictly validates an EPUB archive structure before publishing it into `books/`.
/// Verifies ZIP magic/integrity, entry count, central-directory compression ratios,
/// presence of `META-INF/container.xml`, and readability of its referenced OPF package.
pub(crate) fn validate_epub_archive_structure(path: &Path) -> Result<(), AppError> {
    let mut file =
        File::open(path).map_err(|_| AppError::validation("No se pudo abrir el archivo EPUB."))?;
    let meta = file
        .metadata()
        .map_err(|_| AppError::validation("No se pudo inspeccionar el archivo EPUB."))?;
    if !meta.is_file() {
        return Err(AppError::validation(
            "El archivo EPUB no es un archivo regular válido.",
        ));
    }

    let mut header = [0u8; 4];
    file.read_exact(&mut header)
        .map_err(|_| AppError::validation("El archivo EPUB está dañado o incompleto."))?;
    if !validate_epub_magic(&header) {
        return Err(AppError::validation(
            "El archivo EPUB no tiene una firma ZIP válida.",
        ));
    }
    file.rewind()
        .map_err(|_| AppError::io("No se pudo reiniciar lectura del archivo EPUB."))?;

    let mut archive = ZipArchive::new(file)
        .map_err(|_| AppError::validation("El archivo EPUB no es un contenedor ZIP válido."))?;
    let lookup = build_zip_lookup(&mut archive)?;

    for idx in 0..archive.len() {
        let entry = archive.by_index(idx).map_err(|_| {
            AppError::validation("El archivo EPUB contiene una entrada ZIP inválida.")
        })?;
        let uncompressed = entry.size();
        let compressed = entry.compressed_size();
        if uncompressed > BOMB_CHECK_MIN_UNCOMPRESSED_BYTES {
            let denom = compressed.max(1);
            if uncompressed / denom > MAX_EPUB_DECOMPRESSION_RATIO {
                return Err(AppError::validation(
                    "Relación de compresión sospechosa detectada en el archivo EPUB.",
                ));
            }
        }
    }

    let raw_opf_path = find_container_opf_path(&mut archive, &lookup)?.ok_or_else(|| {
        AppError::validation(
            "El archivo EPUB no contiene un META-INF/container.xml válido con ruta OPF.",
        )
    })?;
    if raw_opf_path.contains('\\') || raw_opf_path.contains('\0') {
        return Err(AppError::validation(
            "La ruta OPF declarada en container.xml es inválida.",
        ));
    }
    let opf_path = resolve_zip_relative_path("", &raw_opf_path)?;
    if opf_path.is_empty() || opf_path.contains('\\') || opf_path.contains('\0') {
        return Err(AppError::validation(
            "La ruta OPF declarada en container.xml es inválida.",
        ));
    }

    let opf_bytes = read_zip_entry_bounded(&mut archive, &lookup, &opf_path, MAX_EPUB_XML_BYTES)?
        .ok_or_else(|| {
        AppError::validation("El archivo OPF referenciado por container.xml no existe.")
    })?;
    let opf_xml = String::from_utf8_lossy(&opf_bytes);
    let mut reader = Reader::from_str(&opf_xml);
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_dangling_amp = true;
    let mut saw_package = false;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.local_name().as_ref().eq_ignore_ascii_case("package") {
                    saw_package = true;
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => {
                return Err(AppError::validation(
                    "El manifiesto OPF del EPUB tiene formato XML inválido.",
                ));
            }
            _ => {}
        }
    }
    if !saw_package {
        return Err(AppError::validation(
            "El manifiesto OPF del EPUB no contiene un elemento package válido.",
        ));
    }

    Ok(())
}

fn find_opf_path(
    archive: &mut ZipArchive<File>,
    lookup: &HashMap<String, String>,
) -> Result<String, AppError> {
    if let Ok(Some(raw_opf)) = find_container_opf_path(archive, lookup) {
        let raw_key = normalize_zip_key(&raw_opf);
        if lookup.contains_key(&raw_key) {
            return Ok(raw_opf);
        }
        if let Ok(resolved) = resolve_zip_relative_path("", &raw_opf) {
            let resolved_key = normalize_zip_key(&resolved);
            if lookup.contains_key(&resolved_key) {
                return Ok(resolved);
            }
        }
    }

    // Fallback scan for single-OPF packages whose container.xml is absent/malformed
    for actual_name in lookup.values() {
        if actual_name.to_ascii_lowercase().ends_with(".opf") {
            return Ok(actual_name.clone());
        }
    }
    Err(AppError::validation(
        "El archivo EPUB no contiene un manifiesto OPF legible.",
    ))
}

fn is_html_manifest_item(zip_path: &str, media_type: &str) -> bool {
    let mt = media_type.to_ascii_lowercase();
    let lower = zip_path.to_ascii_lowercase();
    if mt == "application/xhtml+xml" || mt == "text/html" || mt.contains("html") {
        return true;
    }
    if mt.starts_with("image/") || mt.contains("css") || mt.contains("font") {
        return false;
    }
    lower.ends_with(".xhtml") || lower.ends_with(".html") || lower.ends_with(".htm")
}

fn extract_heading_title_from_html(markup: &str, fallback: &str) -> String {
    let prefix = if markup.len() > 8192 {
        let mut end = 8192;
        while end > 0 && !markup.is_char_boundary(end) {
            end -= 1;
        }
        &markup[..end]
    } else {
        markup
    };

    let mut reader = Reader::from_str(prefix);
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_dangling_amp = true;

    let mut h1_text: Option<String> = None;
    let mut h2_text: Option<String> = None;
    let mut title_text: Option<String> = None;

    let mut active_tag: Option<String> = None;
    let mut buf = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                if active_tag.is_none()
                    && ((tag == "h1" && h1_text.is_none())
                        || (tag == "h2" && h2_text.is_none())
                        || (tag == "title" && title_text.is_none()))
                {
                    active_tag = Some(tag);
                    buf.clear();
                }
            }
            Ok(Event::End(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                if active_tag.as_deref() == Some(tag.as_str()) {
                    let cleaned = collapse_whitespace(&buf, 200);
                    if !cleaned.is_empty() {
                        match tag.as_str() {
                            "h1" => {
                                h1_text = Some(cleaned);
                                break;
                            }
                            "h2" if h2_text.is_none() => h2_text = Some(cleaned),
                            "title"
                                if title_text.is_none()
                                    && !cleaned.eq_ignore_ascii_case("unknown") =>
                            {
                                title_text = Some(cleaned);
                            }
                            _ => {}
                        }
                    }
                    active_tag = None;
                    buf.clear();
                }
            }
            Ok(Event::Text(t)) if active_tag.is_some() => {
                buf.push_str(&t.xml10_content());
            }
            Ok(Event::CData(c)) if active_tag.is_some() => {
                buf.push_str(&c);
            }
            Ok(Event::GeneralRef(r)) if active_tag.is_some() => {
                push_ref_text(&mut buf, &r);
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    h1_text
        .or(h2_text)
        .or(title_text)
        .unwrap_or_else(|| fallback.to_string())
}

fn parse_nav_toc(
    nav_markup: &str,
    nav_zip_path: &str,
    chapter_by_norm_path: &HashMap<String, i64>,
) -> Vec<EpubTocEntry> {
    let mut reader = Reader::from_str(nav_markup);
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_dangling_amp = true;

    let mut fallback_entries: Vec<EpubTocEntry> = Vec::new();
    let mut toc_entries: Vec<EpubTocEntry> = Vec::new();
    let mut in_nav = false;
    let mut is_toc_nav = false;
    let mut ol_depth: usize = 0;
    let mut in_li = false;
    let mut current_href: Option<String> = None;
    let mut capture_label = false;
    let mut label_buf = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                match tag.as_str() {
                    "nav" => {
                        in_nav = true;
                        is_toc_nav = false;
                        for attr in e.attributes().flatten() {
                            if attr.key.local_name().as_ref().eq_ignore_ascii_case("type") {
                                if let Ok(v) = attr.normalized_value(XmlVersion::Implicit1_0) {
                                    if v.split_whitespace().any(|t| t == "toc") {
                                        is_toc_nav = true;
                                    }
                                }
                            }
                        }
                    }
                    "ol" if in_nav => {
                        ol_depth = ol_depth.saturating_add(1);
                    }
                    "li" if in_nav && ol_depth > 0 => {
                        in_li = true;
                        current_href = None;
                    }
                    "a" if in_li && !capture_label => {
                        for attr in e.attributes().flatten() {
                            if attr.key.local_name().as_ref().eq_ignore_ascii_case("href") {
                                if let Ok(v) = attr.normalized_value(XmlVersion::Implicit1_0) {
                                    current_href = Some(v.into_owned());
                                }
                            }
                        }
                        capture_label = true;
                        label_buf.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::End(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                match tag.as_str() {
                    "nav" => {
                        if is_toc_nav && !toc_entries.is_empty() {
                            return toc_entries;
                        }
                        in_nav = false;
                        is_toc_nav = false;
                        ol_depth = 0;
                        in_li = false;
                        capture_label = false;
                    }
                    "ol" if in_nav => {
                        ol_depth = ol_depth.saturating_sub(1);
                    }
                    "li" => {
                        in_li = false;
                        current_href = None;
                    }
                    "a" if capture_label => {
                        let label = collapse_whitespace(&label_buf, 200);
                        if let Some(href) = current_href.take() {
                            let depth = (ol_depth.saturating_sub(1)).min(MAX_EPUB_TOC_DEPTH) as i64;
                            if !label.is_empty() {
                                if let Ok(target_zip) =
                                    resolve_zip_relative_path(nav_zip_path, &href)
                                {
                                    let (_, anchor_id) = split_href(&href);
                                    let norm = normalize_zip_key(&target_zip);
                                    if let Some(&ch_idx) = chapter_by_norm_path.get(&norm) {
                                        let dest = if is_toc_nav {
                                            &mut toc_entries
                                        } else {
                                            &mut fallback_entries
                                        };
                                        if dest.len() < MAX_EPUB_TOC_ENTRIES {
                                            let id = format!("toc-{}", dest.len());
                                            dest.push(EpubTocEntry {
                                                id,
                                                label,
                                                chapter_index: ch_idx,
                                                anchor_id,
                                                depth,
                                            });
                                        }
                                    }
                                }
                            }
                        }
                        capture_label = false;
                        label_buf.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(t)) if capture_label => {
                label_buf.push_str(&t.xml10_content());
            }
            Ok(Event::CData(c)) if capture_label => {
                label_buf.push_str(c.as_ref());
            }
            Ok(Event::GeneralRef(r)) if capture_label => {
                push_ref_text(&mut label_buf, &r);
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    if !toc_entries.is_empty() {
        toc_entries
    } else {
        fallback_entries
    }
}

fn parse_ncx_toc(
    ncx_markup: &str,
    ncx_zip_path: &str,
    chapter_by_norm_path: &HashMap<String, i64>,
) -> Vec<EpubTocEntry> {
    let mut reader = Reader::from_str(ncx_markup);
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_dangling_amp = true;

    struct NavFrame {
        label: String,
        src: Option<String>,
        depth: i64,
        emitted: bool,
    }

    let mut toc: Vec<EpubTocEntry> = Vec::new();
    let mut stack: Vec<NavFrame> = Vec::new();
    let mut in_text = false;
    let mut text_buf = String::new();

    let flush_frame = |frame: &mut NavFrame, toc: &mut Vec<EpubTocEntry>| {
        if frame.emitted || toc.len() >= MAX_EPUB_TOC_ENTRIES {
            frame.emitted = true;
            return;
        }
        if let Some(src) = frame.src.as_deref() {
            if !frame.label.is_empty() {
                if let Ok(target_zip) = resolve_zip_relative_path(ncx_zip_path, src) {
                    let (_, anchor_id) = split_href(src);
                    let norm = normalize_zip_key(&target_zip);
                    if let Some(&ch_idx) = chapter_by_norm_path.get(&norm) {
                        let id = format!("toc-{}", toc.len());
                        toc.push(EpubTocEntry {
                            id,
                            label: frame.label.clone(),
                            chapter_index: ch_idx,
                            anchor_id,
                            depth: frame.depth.min(MAX_EPUB_TOC_DEPTH as i64),
                        });
                    }
                }
            }
        }
        frame.emitted = true;
    };

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                match tag.as_str() {
                    "navpoint" => {
                        if let Some(parent) = stack.last_mut() {
                            flush_frame(parent, &mut toc);
                        }
                        let depth = stack.len() as i64;
                        stack.push(NavFrame {
                            label: String::new(),
                            src: None,
                            depth,
                            emitted: false,
                        });
                    }
                    "text" if !stack.is_empty() => {
                        in_text = true;
                        text_buf.clear();
                    }
                    "content" => {
                        if let Some(top) = stack.last_mut() {
                            for attr in e.attributes().flatten() {
                                if attr.key.local_name().as_ref().eq_ignore_ascii_case("src") {
                                    if let Ok(v) = attr.normalized_value(XmlVersion::Implicit1_0) {
                                        top.src = Some(v.into_owned());
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                if tag == "content" {
                    if let Some(top) = stack.last_mut() {
                        for attr in e.attributes().flatten() {
                            if attr.key.local_name().as_ref().eq_ignore_ascii_case("src") {
                                if let Ok(v) = attr.normalized_value(XmlVersion::Implicit1_0) {
                                    top.src = Some(v.into_owned());
                                }
                            }
                        }
                    }
                }
            }
            Ok(Event::End(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                match tag.as_str() {
                    "text" if in_text => {
                        if let Some(top) = stack.last_mut() {
                            if top.label.is_empty() {
                                top.label = collapse_whitespace(&text_buf, 200);
                            }
                        }
                        in_text = false;
                        text_buf.clear();
                    }
                    "navpoint" => {
                        if let Some(mut frame) = stack.pop() {
                            flush_frame(&mut frame, &mut toc);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(t)) if in_text => {
                text_buf.push_str(&t.xml10_content());
            }
            Ok(Event::CData(c)) if in_text => {
                text_buf.push_str(c.as_ref());
            }
            Ok(Event::GeneralRef(r)) if in_text => {
                push_ref_text(&mut text_buf, &r);
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    toc
}

#[allow(clippy::too_many_arguments)]
fn handle_opf_attrs(
    tag: &str,
    e: &quick_xml::events::BytesStart<'_>,
    opf_path: &str,
    cover_meta_id: &mut Option<String>,
    nav_item: &mut Option<ManifestItem>,
    ncx_fallback: &mut Option<ManifestItem>,
    manifest_by_id: &mut HashMap<String, ManifestItem>,
    manifest_order: &mut Vec<ManifestItem>,
    spine_toc_id: &mut Option<String>,
    spine_idrefs: &mut Vec<String>,
) {
    match tag {
        "meta" => {
            let mut name_attr = None;
            let mut content_attr = None;
            for attr in e.attributes().flatten() {
                let k = attr.key.local_name().as_ref().to_ascii_lowercase();
                if let Ok(v) = attr.normalized_value(XmlVersion::Implicit1_0) {
                    if k == "name" {
                        name_attr = Some(v.into_owned());
                    } else if k == "content" {
                        content_attr = Some(v.into_owned());
                    }
                }
            }
            if name_attr.as_deref() == Some("cover") && cover_meta_id.is_none() {
                if let Some(cid) = content_attr {
                    if !cid.trim().is_empty() {
                        *cover_meta_id = Some(cid.trim().to_string());
                    }
                }
            }
        }
        "item" => {
            let mut id = String::new();
            let mut href = String::new();
            let mut media_type = String::new();
            let mut properties = String::new();
            for attr in e.attributes().flatten() {
                let k = attr.key.local_name().as_ref().to_ascii_lowercase();
                if let Ok(v) = attr.normalized_value(XmlVersion::Implicit1_0) {
                    match k.as_str() {
                        "id" => id = v.into_owned(),
                        "href" => href = v.into_owned(),
                        "media-type" => media_type = v.to_ascii_lowercase(),
                        "properties" => properties = v.into_owned(),
                        _ => {}
                    }
                }
            }
            if !id.is_empty() && !href.is_empty() {
                if let Ok(zip_path) = resolve_zip_relative_path(opf_path, &href) {
                    let item = ManifestItem {
                        id: id.clone(),
                        zip_path,
                        media_type,
                        properties,
                    };
                    if item.properties.split_whitespace().any(|p| p == "nav") && nav_item.is_none()
                    {
                        *nav_item = Some(item.clone());
                    }
                    if item.media_type == "application/x-dtbncx+xml" && ncx_fallback.is_none() {
                        *ncx_fallback = Some(item.clone());
                    }
                    manifest_by_id.insert(id, item.clone());
                    manifest_order.push(item);
                }
            }
        }
        "spine" => {
            for attr in e.attributes().flatten() {
                if attr.key.local_name().as_ref().eq_ignore_ascii_case("toc") {
                    if let Ok(v) = attr.normalized_value(XmlVersion::Implicit1_0) {
                        *spine_toc_id = Some(v.into_owned());
                    }
                }
            }
        }
        "itemref" => {
            let mut idref = String::new();
            let mut linear = true;
            for attr in e.attributes().flatten() {
                let k = attr.key.local_name().as_ref().to_ascii_lowercase();
                if let Ok(v) = attr.normalized_value(XmlVersion::Implicit1_0) {
                    if k == "idref" {
                        idref = v.into_owned();
                    } else if k == "linear" && v.trim().eq_ignore_ascii_case("no") {
                        linear = false;
                    }
                }
            }
            if linear && !idref.is_empty() && spine_idrefs.len() < MAX_EPUB_SPINE_CHAPTERS {
                spine_idrefs.push(idref);
            }
        }
        _ => {}
    }
}

fn parse_epub_package(
    archive: &mut ZipArchive<File>,
    lookup: &HashMap<String, String>,
    options: ParsePackageOptions,
) -> Result<ParsedEpubPackage, AppError> {
    let opf_path = find_opf_path(archive, lookup)?;
    let opf_bytes = read_zip_entry_bounded(archive, lookup, &opf_path, MAX_EPUB_XML_BYTES)?
        .ok_or_else(|| AppError::validation("No se pudo leer el archivo OPF del EPUB."))?;
    let opf_xml = String::from_utf8_lossy(&opf_bytes);

    let mut title: Option<String> = None;
    let mut author: Option<String> = None;
    let mut publication_year: Option<i64> = None;
    let mut cover_meta_id: Option<String> = None;
    let mut spine_toc_id: Option<String> = None;

    let mut manifest_by_id: HashMap<String, ManifestItem> = HashMap::new();
    let mut manifest_order: Vec<ManifestItem> = Vec::new();
    let mut nav_item: Option<ManifestItem> = None;
    let mut ncx_fallback: Option<ManifestItem> = None;
    let mut spine_idrefs: Vec<String> = Vec::new();

    let mut active_meta_tag: Option<&'static str> = None;
    let mut meta_buf = String::new();

    let mut reader = Reader::from_str(&opf_xml);
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_dangling_amp = true;

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                match tag.as_str() {
                    "title" if title.is_none() => {
                        active_meta_tag = Some("title");
                        meta_buf.clear();
                    }
                    "creator" if author.is_none() => {
                        active_meta_tag = Some("creator");
                        meta_buf.clear();
                    }
                    "date" if publication_year.is_none() => {
                        active_meta_tag = Some("date");
                        meta_buf.clear();
                    }
                    "meta" | "item" | "spine" | "itemref" => {
                        handle_opf_attrs(
                            &tag,
                            e,
                            &opf_path,
                            &mut cover_meta_id,
                            &mut nav_item,
                            &mut ncx_fallback,
                            &mut manifest_by_id,
                            &mut manifest_order,
                            &mut spine_toc_id,
                            &mut spine_idrefs,
                        );
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                if matches!(tag.as_str(), "meta" | "item" | "spine" | "itemref") {
                    handle_opf_attrs(
                        &tag,
                        e,
                        &opf_path,
                        &mut cover_meta_id,
                        &mut nav_item,
                        &mut ncx_fallback,
                        &mut manifest_by_id,
                        &mut manifest_order,
                        &mut spine_toc_id,
                        &mut spine_idrefs,
                    );
                }
            }
            Ok(Event::End(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                if let Some(kind) = active_meta_tag {
                    if tag == kind {
                        if kind == "date" {
                            if publication_year.is_none() {
                                publication_year = extract_year_from_date_str(&meta_buf);
                            }
                        } else {
                            let max_len = if kind == "title" { 512 } else { 256 };
                            let cleaned = clean_bounded_text(
                                &collapse_whitespace(&meta_buf, max_len),
                                max_len,
                            );
                            if !cleaned.is_empty() {
                                if kind == "title" && title.is_none() {
                                    title = Some(cleaned);
                                } else if kind == "creator" && author.is_none() {
                                    author = Some(cleaned);
                                }
                            }
                        }
                        active_meta_tag = None;
                        meta_buf.clear();
                    }
                }
            }
            Ok(Event::Text(t)) if active_meta_tag.is_some() => {
                meta_buf.push_str(&t.xml10_content());
            }
            Ok(Event::CData(c)) if active_meta_tag.is_some() => {
                meta_buf.push_str(&c);
            }
            Ok(Event::GeneralRef(r)) if active_meta_tag.is_some() => {
                push_ref_text(&mut meta_buf, &r);
            }
            Ok(Event::Eof) => break,
            Err(_) => {
                return Err(AppError::validation(
                    "El manifiesto OPF del EPUB tiene formato XML inválido.",
                ));
            }
            _ => {}
        }
    }

    let mut chapters: Vec<ParsedSpineChapter> = Vec::with_capacity(spine_idrefs.len());
    let mut chapter_by_norm_path: HashMap<String, i64> = HashMap::new();

    for idref in spine_idrefs {
        let Some(item) = manifest_by_id.get(&idref) else {
            continue;
        };
        let index = chapters.len() as i64;
        let is_html = is_html_manifest_item(&item.zip_path, &item.media_type);
        let norm = normalize_zip_key(&item.zip_path);
        chapter_by_norm_path.entry(norm).or_insert(index);
        chapters.push(ParsedSpineChapter {
            index,
            zip_path: item.zip_path.clone(),
            media_type: item.media_type.clone(),
            is_html,
            title: format!("Capítulo {}", index + 1),
            has_toc_title: false,
        });
    }

    if chapters.is_empty() {
        for item in &manifest_order {
            if is_html_manifest_item(&item.zip_path, &item.media_type) {
                let index = chapters.len() as i64;
                let norm = normalize_zip_key(&item.zip_path);
                chapter_by_norm_path.entry(norm).or_insert(index);
                chapters.push(ParsedSpineChapter {
                    index,
                    zip_path: item.zip_path.clone(),
                    media_type: item.media_type.clone(),
                    is_html: true,
                    title: format!("Capítulo {}", index + 1),
                    has_toc_title: false,
                });
                if chapters.len() >= MAX_EPUB_SPINE_CHAPTERS {
                    break;
                }
            }
        }
    }

    // Resolve raster cover candidate without extracting chapters
    let cover_candidate = manifest_order
        .iter()
        .find(|it| {
            it.properties.split_whitespace().any(|p| p == "cover-image")
                && is_raster_extension_or_mime(&it.zip_path, &it.media_type)
        })
        .or_else(|| {
            cover_meta_id
                .as_ref()
                .and_then(|cid| manifest_by_id.get(cid))
                .filter(|it| is_raster_extension_or_mime(&it.zip_path, &it.media_type))
        })
        .or_else(|| {
            manifest_order.iter().find(|it| {
                (it.id.to_ascii_lowercase().contains("cover")
                    || it.zip_path.to_ascii_lowercase().contains("cover"))
                    && is_raster_extension_or_mime(&it.zip_path, &it.media_type)
            })
        });

    let mut cover_zip_path: Option<String> = None;
    let mut cover_mime_type: Option<String> = None;
    if let Some(cov) = cover_candidate {
        if is_raster_extension_or_mime(&cov.zip_path, &cov.media_type) {
            if options.probe_cover_mime {
                if let Ok(Some(prefix)) = read_zip_entry_prefix_bounded(
                    archive,
                    lookup,
                    &cov.zip_path,
                    MAX_EPUB_ASSET_BYTES,
                    COVER_MIME_PROBE_BYTES,
                ) {
                    if let Some(detected_mime) = detect_raster_mime_from_bytes(&prefix) {
                        cover_zip_path = Some(cov.zip_path.clone());
                        cover_mime_type = Some(detected_mime.to_string());
                    }
                }
            } else {
                cover_zip_path = Some(cov.zip_path.clone());
            }
        }
    }

    let mut toc: Vec<EpubTocEntry> = Vec::new();
    if options.load_toc {
        if let Some(ref nav) = nav_item {
            if let Ok(Some(bytes)) =
                read_zip_entry_bounded(archive, lookup, &nav.zip_path, MAX_EPUB_XML_BYTES)
            {
                let nav_str = String::from_utf8_lossy(&bytes);
                toc = parse_nav_toc(&nav_str, &nav.zip_path, &chapter_by_norm_path);
            }
        }
        if toc.is_empty() {
            let ncx = spine_toc_id
                .as_deref()
                .and_then(|id| manifest_by_id.get(id))
                .or(ncx_fallback.as_ref());
            if let Some(ncx_item) = ncx {
                if let Ok(Some(bytes)) =
                    read_zip_entry_bounded(archive, lookup, &ncx_item.zip_path, MAX_EPUB_XML_BYTES)
                {
                    let ncx_str = String::from_utf8_lossy(&bytes);
                    toc = parse_ncx_toc(&ncx_str, &ncx_item.zip_path, &chapter_by_norm_path);
                }
            }
        }

        let mut toc_title_by_ch: HashMap<i64, String> = HashMap::new();
        for entry in &toc {
            toc_title_by_ch
                .entry(entry.chapter_index)
                .or_insert_with(|| entry.label.clone());
        }

        for ch in &mut chapters {
            if let Some(t) = toc_title_by_ch.get(&ch.index) {
                ch.title = t.clone();
                ch.has_toc_title = true;
            }
        }

        if options.scan_chapter_headings {
            let mut head_cache: HashMap<String, String> = HashMap::new();
            let mut heading_scan_bytes: usize = 0;
            for ch in &mut chapters {
                if ch.has_toc_title || !ch.is_html {
                    continue;
                }
                let key = normalize_zip_key(&ch.zip_path);
                if let Some(cached) = head_cache.get(&key) {
                    if !cached.is_empty() {
                        ch.title = cached.clone();
                    }
                    continue;
                }
                if heading_scan_bytes >= MAX_EPUB_HEADING_SCAN_BYTES {
                    break;
                }
                let extracted = match read_zip_entry_prefix_bounded(
                    archive,
                    lookup,
                    &ch.zip_path,
                    MAX_EPUB_CHAPTER_BYTES,
                    EPUB_HEADING_PREFIX_BYTES,
                ) {
                    Ok(Some(bytes)) => {
                        heading_scan_bytes = heading_scan_bytes.saturating_add(bytes.len());
                        let s = String::from_utf8_lossy(&bytes);
                        extract_heading_title_from_html(&s, &ch.title)
                    }
                    _ => ch.title.clone(),
                };
                head_cache.insert(key, extracted.clone());
                ch.title = extracted;
            }

            if toc.is_empty() {
                for ch in &chapters {
                    toc.push(EpubTocEntry {
                        id: format!("toc-{}", ch.index),
                        label: ch.title.clone(),
                        chapter_index: ch.index,
                        anchor_id: None,
                        depth: 0,
                    });
                }
            }
        }
    }

    Ok(ParsedEpubPackage {
        title,
        author,
        publication_year,
        chapters,
        toc,
        cover_zip_path,
        cover_mime_type,
    })
}

pub fn extract_epub_metadata(
    books_dir: &Path,
    relative_path: &str,
) -> Result<EpubMetadataReport, AppError> {
    let (mut archive, lookup) = open_validated_epub_archive(books_dir, relative_path)?;
    let pkg = parse_epub_package(
        &mut archive,
        &lookup,
        ParsePackageOptions {
            probe_cover_mime: true,
            load_toc: false,
            scan_chapter_headings: false,
        },
    )?;
    Ok(EpubMetadataReport {
        title: pkg.title,
        author: pkg.author,
        publication_year: pkg.publication_year,
        page_count: pkg.chapters.len() as i64,
        has_cover: pkg.cover_zip_path.is_some(),
        cover_mime_type: pkg.cover_mime_type,
    })
}

pub fn read_epub_cover_image(
    books_dir: &Path,
    relative_path: &str,
) -> Result<Option<(Vec<u8>, String)>, AppError> {
    let (mut archive, lookup) = open_validated_epub_archive(books_dir, relative_path)?;
    let pkg = parse_epub_package(
        &mut archive,
        &lookup,
        ParsePackageOptions {
            probe_cover_mime: false,
            load_toc: false,
            scan_chapter_headings: false,
        },
    )?;
    let Some(zip_path) = pkg.cover_zip_path else {
        return Ok(None);
    };
    let Some(bytes) =
        read_zip_entry_bounded(&mut archive, &lookup, &zip_path, MAX_EPUB_ASSET_BYTES)?
    else {
        return Ok(None);
    };
    let Some(mime) = detect_raster_mime_from_bytes(&bytes) else {
        return Ok(None);
    };
    Ok(Some((bytes, mime.to_string())))
}

pub fn open_epub_book(books_dir: &Path, relative_path: &str) -> Result<EpubBookManifest, AppError> {
    let session = get_or_open_cached_session_in_books_dir(books_dir, relative_path)?;
    let pkg = session.get_or_parse_package()?;
    if pkg.chapters.is_empty() {
        return Err(AppError::validation(
            "Este EPUB no contiene capítulos legibles en su spine.",
        ));
    }
    let chapters = pkg
        .chapters
        .iter()
        .map(|c| EpubChapterSummary {
            index: c.index,
            zip_path: c.zip_path.clone(),
            title: c.title.clone(),
            is_html: c.is_html,
        })
        .collect::<Vec<_>>();
    Ok(EpubBookManifest {
        title: pkg
            .title
            .clone()
            .unwrap_or_else(|| "Libro EPUB".to_string()),
        author: pkg.author.clone(),
        chapter_count: chapters.len() as i64,
        chapters,
        toc: pkg.toc.clone(),
    })
}

pub fn read_epub_chapter(
    books_dir: &Path,
    relative_path: &str,
    chapter_index: i64,
) -> Result<EpubChapterPayload, AppError> {
    if chapter_index < 0 {
        return Err(AppError::validation("Índice de capítulo inválido."));
    }
    let session = get_or_open_cached_session_in_books_dir(books_dir, relative_path)?;
    let pkg = session.get_or_parse_package()?;
    let Some(ch) = pkg.chapters.get(chapter_index as usize) else {
        return Err(AppError::not_found("Capítulo de EPUB no encontrado."));
    };

    let raw_markup =
        if !ch.is_html && ch.media_type.starts_with("image/") && ch.media_type != "image/svg+xml" {
            let file_name = ch
                .zip_path
                .rsplit('/')
                .next()
                .unwrap_or(&ch.zip_path)
                .replace('&', "&amp;")
                .replace('"', "&quot;")
                .replace('<', "&lt;")
                .replace('>', "&gt;");
            format!("<p><img src=\"{file_name}\" alt=\"Ilustración\" /></p>")
        } else {
            let mut archive = session.archive.lock().unwrap_or_else(|p| p.into_inner());
            let Some(bytes) = read_zip_entry_bounded(
                &mut archive,
                &session.lookup,
                &ch.zip_path,
                MAX_EPUB_CHAPTER_BYTES,
            )?
            else {
                return Err(AppError::not_found(
                    "No se pudo leer el contenido del capítulo EPUB.",
                ));
            };
            String::from_utf8_lossy(&bytes).into_owned()
        };

    Ok(EpubChapterPayload {
        index: ch.index,
        zip_path: ch.zip_path.clone(),
        title: ch.title.clone(),
        is_html: ch.is_html,
        raw_markup,
    })
}

fn read_raster_asset_from_session(
    session: &Arc<CachedEpubSession>,
    clean_zip_path: &str,
) -> Result<(Vec<u8>, &'static str), AppError> {
    let zip_key = normalize_zip_key(clean_zip_path);
    {
        let mut cache = epub_session_cache()
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if let Some((shared, mime)) = cache.assets.get(
            &session.canonical_key,
            &zip_key,
            session.file_len,
            session.mtime_nanos,
        ) {
            drop(cache);
            return Ok((shared.to_vec(), mime));
        }
    }

    let bytes = {
        let mut archive = session.archive.lock().unwrap_or_else(|p| p.into_inner());
        let Some(bytes) = read_zip_entry_bounded(
            &mut archive,
            &session.lookup,
            clean_zip_path,
            MAX_EPUB_ASSET_BYTES,
        )?
        else {
            return Err(AppError::not_found("Imagen interna no encontrada en EPUB."));
        };
        bytes
    };

    let Some(mime) = detect_raster_mime_from_bytes(&bytes) else {
        return Err(AppError::validation(
            "Solo se permiten imágenes rasterizadas válidas en el lector EPUB.",
        ));
    };

    if bytes.len() <= MAX_EPUB_ASSET_CACHE_BYTES {
        let shared: Arc<[u8]> = Arc::from(bytes.as_slice());
        let mut cache = epub_session_cache()
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        cache.assets.insert(
            &session.canonical_key,
            &zip_key,
            session.file_len,
            session.mtime_nanos,
            mime,
            shared,
        );
    }

    Ok((bytes, mime))
}

pub(crate) fn try_get_cached_epub_raster_asset_from_books_dir(
    books_dir: &Path,
    relative_epub: &str,
    zip_path: &str,
) -> Option<(Vec<u8>, &'static str)> {
    let clean_zip_path = validate_direct_zip_path(zip_path).ok()?;
    let lower = clean_zip_path.to_ascii_lowercase();
    if lower.ends_with(".svg") || lower.ends_with(".svgz") {
        return None;
    }
    let (stem, ext) = validate_book_relative_path(relative_epub).ok()?;
    let candidate = books_dir.join(format!("{stem}.{ext}"));
    let meta = fs::symlink_metadata(&candidate).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let canonical = fs::canonicalize(&candidate).ok()?;
    let canonical_key = normalize_path_cache_key(&canonical);
    let zip_key = normalize_zip_key(&clean_zip_path);
    let file_len = meta.len();
    let mtime_nanos = file_mtime_nanos(&meta);

    let mut cache = epub_session_cache()
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let (shared, mime) = cache
        .assets
        .get(&canonical_key, &zip_key, file_len, mtime_nanos)?;
    Some((shared.to_vec(), mime))
}

pub(crate) fn read_epub_raster_asset_from_books_dir(
    books_dir: &Path,
    relative_epub: &str,
    zip_path: &str,
) -> Result<(Vec<u8>, &'static str), AppError> {
    let clean_zip_path = validate_direct_zip_path(zip_path)?;
    let lower = clean_zip_path.to_ascii_lowercase();
    if lower.ends_with(".svg") || lower.ends_with(".svgz") {
        return Err(AppError::validation(
            "Los recursos SVG dentro de EPUB están bloqueados por seguridad.",
        ));
    }

    let session = get_or_open_cached_session_in_books_dir(books_dir, relative_epub)?;
    read_raster_asset_from_session(&session, &clean_zip_path)
}

#[cfg(test)]
pub fn read_epub_raster_asset(
    epub_file_path: &Path,
    zip_path: &str,
) -> Result<(Vec<u8>, &'static str), AppError> {
    let clean_zip_path = validate_direct_zip_path(zip_path)?;
    let lower = clean_zip_path.to_ascii_lowercase();
    if lower.ends_with(".svg") || lower.ends_with(".svgz") {
        return Err(AppError::validation(
            "Los recursos SVG dentro de EPUB están bloqueados por seguridad.",
        ));
    }

    let meta = fs::symlink_metadata(epub_file_path)
        .map_err(|_| AppError::not_found("EPUB no encontrado."))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        evict_cached_book(epub_file_path);
        return Err(AppError::validation("Ruta de EPUB no válida."));
    }
    let raw_key = normalize_path_cache_key(epub_file_path);
    let file_len = meta.len();
    let mtime_nanos = file_mtime_nanos(&meta);

    let cached_session = {
        let mut cache = epub_session_cache()
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        cache.get_session(&raw_key, file_len, mtime_nanos)
    };
    let session = match cached_session {
        Some(s) => s,
        None => {
            let canonical = fs::canonicalize(epub_file_path)
                .map_err(|_| AppError::not_found("EPUB no encontrado."))?;
            get_or_open_cached_session_canonical(&canonical)?
        }
    };

    read_raster_asset_from_session(&session, &clean_zip_path)
}

fn skip_text_tag_index(tag: &str) -> Option<usize> {
    match tag {
        "script" => Some(0),
        "style" => Some(1),
        "head" => Some(2),
        "title" => Some(3),
        "svg" => Some(4),
        "noscript" => Some(5),
        "template" => Some(6),
        "iframe" => Some(7),
        "object" => Some(8),
        "embed" => Some(9),
        _ => None,
    }
}

fn is_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "p" | "div"
            | "br"
            | "hr"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "li"
            | "tr"
            | "td"
            | "th"
            | "blockquote"
            | "section"
            | "article"
            | "aside"
            | "header"
            | "footer"
            | "pre"
            | "dd"
            | "dt"
            | "figcaption"
    )
}

/// Fast O(N) HTML/XHTML to normalized plain text extractor with O(1) skip counters
/// and a strict XML event budget (no heap-heavy DOM, quadratic stack scans, or ReDoS risks).
pub fn extract_html_plain_text(markup: &str, max_chars: usize) -> String {
    let mut reader = Reader::from_str(markup);
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_unmatched_ends = true;
    reader.config_mut().allow_dangling_amp = true;

    let mut raw_text = String::with_capacity(markup.len().min(max_chars).min(32_768));
    let mut skip_counts = [0usize; 10];
    let mut skip_total_depth: usize = 0;
    let mut event_count: usize = 0;
    let soft_limit = max_chars.saturating_mul(2).saturating_add(512);

    loop {
        if raw_text.len() > soft_limit || event_count >= MAX_HTML_XML_EVENTS {
            break;
        }
        event_count += 1;
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                if let Some(idx) = skip_text_tag_index(&tag) {
                    skip_counts[idx] = skip_counts[idx].saturating_add(1);
                    skip_total_depth = skip_total_depth.saturating_add(1);
                } else if skip_total_depth == 0 && is_block_tag(&tag) {
                    raw_text.push(' ');
                }
            }
            Ok(Event::Empty(e)) => {
                if skip_total_depth == 0 {
                    let tag = e.local_name().as_ref().to_ascii_lowercase();
                    if is_block_tag(&tag) {
                        raw_text.push(' ');
                    }
                }
            }
            Ok(Event::End(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                if let Some(idx) = skip_text_tag_index(&tag) {
                    if skip_counts[idx] > 0 {
                        skip_counts[idx] -= 1;
                        skip_total_depth = skip_total_depth.saturating_sub(1);
                    }
                } else if skip_total_depth == 0 && is_block_tag(&tag) {
                    raw_text.push(' ');
                }
            }
            Ok(Event::Text(t)) if skip_total_depth == 0 => {
                raw_text.push_str(&t.xml10_content());
            }
            Ok(Event::CData(c)) if skip_total_depth == 0 => {
                raw_text.push_str(&c);
            }
            Ok(Event::GeneralRef(r)) if skip_total_depth == 0 => {
                push_ref_text(&mut raw_text, &r);
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    clean_book_content_text(&collapse_whitespace(&raw_text, max_chars), max_chars)
}

fn extract_epub_index_sections_with_cap(
    books_dir: &Path,
    relative_path: &str,
    max_decompressed_bytes: usize,
) -> Result<Vec<BookContentSectionInput>, AppError> {
    let (mut archive, lookup) = open_validated_epub_archive(books_dir, relative_path)?;
    let pkg = parse_epub_package(
        &mut archive,
        &lookup,
        ParsePackageOptions {
            probe_cover_mime: false,
            load_toc: true,
            scan_chapter_headings: false,
        },
    )?;

    let mut sections = Vec::new();
    let mut seen_pages = HashSet::new();
    let mut parsed_chapters_cache: HashMap<String, (String, String)> = HashMap::new();
    let mut total_decompressed_bytes: usize = 0;
    let mut total_bytes: usize = 0;

    for ch in &pkg.chapters {
        if !ch.is_html {
            continue;
        }
        let page_number = ch.index + 1;
        if page_number <= 0 || !seen_pages.insert(page_number) {
            continue;
        }

        let key = normalize_zip_key(&ch.zip_path);
        if !parsed_chapters_cache.contains_key(&key) {
            let Some(actual_name) = lookup.get(&key) else {
                continue;
            };
            let entry_declared = archive
                .by_name(actual_name)
                .map_err(|_| AppError::io("Error abriendo entrada interna del EPUB."))?
                .size();
            if total_decompressed_bytes >= max_decompressed_bytes
                || (total_decompressed_bytes as u64).saturating_add(entry_declared)
                    > max_decompressed_bytes as u64
            {
                break;
            }
            let Some(bytes) = read_zip_entry_bounded(
                &mut archive,
                &lookup,
                &ch.zip_path,
                MAX_EPUB_CHAPTER_BYTES,
            )?
            else {
                continue;
            };
            total_decompressed_bytes = total_decompressed_bytes.saturating_add(bytes.len());
            if total_decompressed_bytes > max_decompressed_bytes {
                break;
            }
            let markup = String::from_utf8_lossy(&bytes);
            let plain = extract_html_plain_text(&markup, MAX_BOOK_CONTENT_SECTION_CHARS);
            let heading = if plain.trim().is_empty() {
                String::new()
            } else {
                extract_heading_title_from_html(&markup, "")
            };
            parsed_chapters_cache.insert(key.clone(), (plain, heading));
        }

        let Some((plain_text, cached_heading)) = parsed_chapters_cache.get(&key) else {
            continue;
        };

        let trimmed = plain_text.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resolved_title = if ch.has_toc_title || cached_heading.is_empty() {
            ch.title.as_str()
        } else {
            cached_heading.as_str()
        };
        let section_title = clean_book_content_text(resolved_title.trim(), 256);
        let bytes_needed = section_title.len() + trimmed.len();
        if total_bytes.saturating_add(bytes_needed) > MAX_BOOK_CONTENT_TOTAL_BYTES {
            break;
        }
        total_bytes += bytes_needed;

        sections.push(BookContentSectionInput {
            page_number,
            section_title: Some(section_title),
            content: trimmed.to_string(),
        });
    }

    Ok(sections)
}

/// Extracts search sections directly from the EPUB using the EXACT same 0-based spine order
/// as `open_epub_book`: `page_number = chapter.index + 1` eliminates any off-by-one mismatch.
/// Parses OPF/spine/TOC once without probing the cover and decompresses each unique chapter at most once.
pub fn extract_epub_index_sections(
    books_dir: &Path,
    relative_path: &str,
) -> Result<Vec<BookContentSectionInput>, AppError> {
    extract_epub_index_sections_with_cap(
        books_dir,
        relative_path,
        MAX_EPUB_INDEX_DECOMPRESSED_BYTES,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;
    use std::path::PathBuf;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "librory_epub_test_{}_{}",
                label,
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_test_epub(path: &Path, entries: &[(&str, &[u8])]) {
        let f = File::create(path).unwrap();
        let mut w = ZipWriter::new(f);
        let opts =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in entries {
            w.start_file(*name, opts).unwrap();
            w.write_all(data).unwrap();
        }
        w.finish().unwrap();
    }

    #[test]
    fn shared_spine_eliminates_off_by_one_with_non_html_cover_entry() {
        let dir = TempDirGuard::new("spine");
        let books_dir = dir.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let epub_path = books_dir.join("test-book.epub");

        let container = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;

        let opf = r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Epistemología Computacional</dc:title>
    <dc:creator>Ada Lovelace</dc:creator>
    <dc:date>2021-04-12</dc:date>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="cover-svg" href="images/wrap.svg" media-type="image/svg+xml"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="cover-svg"/>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>"#
            .as_bytes();

        let nav = r#"<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body>
  <nav epub:type="toc">
    <ol>
      <li><a href="text/ch1.xhtml#intro">Capítulo Uno</a></li>
      <li><a href="text/ch2.xhtml">Capítulo Dos</a></li>
    </ol>
  </nav>
</body>
</html>"#
            .as_bytes();

        let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01";
        let svg_bytes = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
        let ch1 = r#"<html><head><title>Ignored Title</title><script>evil()</script><style>body{}</style></head><body><h1>Capítulo Uno</h1><p>Primer &mdash; contenido&nbsp;caf&#233;.</p></body></html>"#.as_bytes();
        let ch2 =
            r#"<html><body><p>Segundo capítulo con <strong>énfasis</strong>.</p></body></html>"#
                .as_bytes();

        write_test_epub(
            &epub_path,
            &[
                ("META-INF/container.xml", container),
                ("OEBPS/content.opf", opf),
                ("OEBPS/nav.xhtml", nav),
                ("OEBPS/images/cover.png", png_bytes),
                ("OEBPS/images/wrap.svg", svg_bytes),
                ("OEBPS/text/ch1.xhtml", ch1),
                ("OEBPS/text/ch2.xhtml", ch2),
            ],
        );

        let meta = extract_epub_metadata(&books_dir, "books/test-book.epub").unwrap();
        assert_eq!(meta.title.as_deref(), Some("Epistemología Computacional"));
        assert_eq!(meta.author.as_deref(), Some("Ada Lovelace"));
        assert_eq!(meta.publication_year, Some(2021));
        assert_eq!(meta.page_count, 3);
        assert!(meta.has_cover);
        assert_eq!(meta.cover_mime_type.as_deref(), Some("image/png"));

        let manifest = open_epub_book(&books_dir, "books/test-book.epub").unwrap();
        assert_eq!(manifest.chapter_count, 3);
        assert_eq!(manifest.chapters[1].zip_path, "OEBPS/text/ch1.xhtml");
        assert_eq!(manifest.chapters[1].title, "Capítulo Uno");
        assert_eq!(manifest.toc.len(), 2);
        assert_eq!(manifest.toc[0].chapter_index, 1);
        assert_eq!(manifest.toc[0].anchor_id.as_deref(), Some("intro"));

        // Crucial off-by-one assertion: ch1 is spine index 1 -> page_number 2, ch2 is index 2 -> page_number 3
        let sections = extract_epub_index_sections(&books_dir, "books/test-book.epub").unwrap();
        assert_eq!(sections.len(), 2);
        assert_eq!(sections[0].page_number, 2);
        assert_eq!(sections[0].section_title.as_deref(), Some("Capítulo Uno"));
        assert!(!sections[0].content.contains("evil()"));
        assert!(!sections[0].content.contains("body{}"));
        assert!(sections[0].content.contains("café."));
        assert_eq!(sections[1].page_number, 3);

        // Raster asset allowed, SVG asset blocked, traversal blocked
        let (cov, cov_mime) = read_epub_raster_asset(&epub_path, "OEBPS/images/cover.png").unwrap();
        assert_eq!(cov, png_bytes);
        assert_eq!(cov_mime, "image/png");
        assert!(read_epub_raster_asset(&epub_path, "OEBPS/images/wrap.svg").is_err());
        assert!(read_epub_raster_asset(&epub_path, "../secret.png").is_err());
        evict_cached_book(&epub_path);
    }

    #[test]
    fn parses_epub2_ncx_nested_toc_correctly() {
        let dir = TempDirGuard::new("ncx");
        let books_dir = dir.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let epub_path = books_dir.join("epub2.epub");

        let container = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="package.opf"/></rootfiles>
</container>"#;
        let opf = br#"<package>
  <metadata><dc:title>Libro 2</dc:title></metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="c1" href="c1.html" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.html" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="c1"/><itemref idref="c2"/>
  </spine>
</package>"#;
        let ncx = r#"<ncx>
  <navMap>
    <navPoint id="p1"><navLabel><text>Parte I</text></navLabel><content src="c1.html"/>
      <navPoint id="p2"><navLabel><text>Sección A</text></navLabel><content src="c2.html#sec-a"/></navPoint>
    </navPoint>
  </navMap>
</ncx>"#
            .as_bytes();

        write_test_epub(
            &epub_path,
            &[
                ("META-INF/container.xml", container),
                ("package.opf", opf),
                ("toc.ncx", ncx),
                ("c1.html", b"<h1>Inicio</h1><p>Texto uno</p>"),
                ("c2.html", b"<p>Texto dos</p>"),
            ],
        );

        let manifest = open_epub_book(&books_dir, "books/epub2.epub").unwrap();
        assert_eq!(manifest.toc.len(), 2);
        assert_eq!(manifest.toc[0].label, "Parte I");
        assert_eq!(manifest.toc[0].depth, 0);
        assert_eq!(manifest.toc[0].chapter_index, 0);
        assert_eq!(manifest.toc[1].label, "Sección A");
        assert_eq!(manifest.toc[1].depth, 1);
        assert_eq!(manifest.toc[1].chapter_index, 1);
        assert_eq!(manifest.toc[1].anchor_id.as_deref(), Some("sec-a"));
        evict_cached_book(&epub_path);
    }

    #[test]
    fn session_cache_hits_invalidates_and_evicts_cleanly_on_windows() {
        let dir = TempDirGuard::new("session_cache");
        let books_dir = dir.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let epub_path = books_dir.join("cache-book.epub");

        let container = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="content.opf"/></rootfiles>
</container>"#;
        let opf = br#"<package>
  <metadata><dc:title>Cache V1</dc:title></metadata>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="img1" href="img.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>"#;
        let png_v1 = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDRv1";
        write_test_epub(
            &epub_path,
            &[
                ("META-INF/container.xml", container),
                ("content.opf", opf),
                ("c1.xhtml", b"<h1>Titulo V1</h1><p>Contenido uno</p>"),
                ("img.png", png_v1),
            ],
        );

        let m1 = open_epub_book(&books_dir, "books/cache-book.epub").unwrap();
        assert_eq!(m1.title, "Cache V1");
        let ch1 = read_epub_chapter(&books_dir, "books/cache-book.epub", 0).unwrap();
        assert!(ch1.raw_markup.contains("Contenido uno"));
        let (a1, mime1) =
            read_epub_raster_asset_from_books_dir(&books_dir, "books/cache-book.epub", "img.png")
                .unwrap();
        assert_eq!(a1, png_v1);
        assert_eq!(mime1, "image/png");

        // Second asset read hits byte LRU.
        let (a1_hit, _) =
            read_epub_raster_asset_from_books_dir(&books_dir, "books/cache-book.epub", "img.png")
                .unwrap();
        assert_eq!(a1_hit, png_v1);

        // Evict handle before rewriting on Windows, then rewrite with different length -> must invalidate.
        evict_cached_book(&epub_path);
        fs::remove_file(&epub_path).unwrap();

        let opf_v2 = br#"<package>
  <metadata><dc:title>Cache V2 Longer Title</dc:title></metadata>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="img1" href="img.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>"#;
        let png_v2 = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR-version-two-longer";
        write_test_epub(
            &epub_path,
            &[
                ("META-INF/container.xml", container),
                ("content.opf", opf_v2),
                (
                    "c1.xhtml",
                    b"<h1>Titulo V2</h1><p>Contenido dos mas largo</p>",
                ),
                ("img.png", png_v2),
            ],
        );

        let m2 = open_epub_book(&books_dir, "books/cache-book.epub").unwrap();
        assert_eq!(m2.title, "Cache V2 Longer Title");
        let (a2, _) =
            read_epub_raster_asset_from_books_dir(&books_dir, "books/cache-book.epub", "img.png")
                .unwrap();
        assert_eq!(a2, png_v2);

        evict_cached_book(&epub_path);
        fs::remove_file(&epub_path).unwrap();
    }

    #[test]
    fn open_and_index_single_pass_skip_cover_decompression_and_keep_heading_titles() {
        let dir = TempDirGuard::new("single_pass_index");
        let books_dir = dir.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let epub_path = books_dir.join("single-pass.epub");

        let container = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="content.opf"/></rootfiles>
</container>"#;
        // Include a non-raster/corrupt cover entry marked cover-image: neither open_epub_book
        // nor extract_epub_index_sections should decompress or fail on it.
        let opf = br#"<package>
  <metadata><dc:title>Sin Probe de Portada</dc:title></metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cov" href="cover.png" media-type="image/png" properties="cover-image"/>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>"#;
        let nav = br#"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body><nav epub:type="toc"><ol><li><a href="c1.xhtml">Desde TOC</a></li></ol></nav></body></html>"#;

        write_test_epub(
            &epub_path,
            &[
                ("META-INF/container.xml", container),
                ("content.opf", opf),
                ("nav.xhtml", nav),
                ("cover.png", b"not-a-valid-png-should-not-be-probed"),
                ("c1.xhtml", b"<h1>Ignorado por TOC</h1><p>Primer texto</p>"),
                ("c2.xhtml", b"<h2>Encabezado H2</h2><p>Segundo texto</p>"),
            ],
        );

        let manifest = open_epub_book(&books_dir, "books/single-pass.epub").unwrap();
        assert_eq!(manifest.chapters[0].title, "Desde TOC");
        assert_eq!(manifest.chapters[1].title, "Encabezado H2");

        let sections = extract_epub_index_sections(&books_dir, "books/single-pass.epub").unwrap();
        assert_eq!(sections.len(), 2);
        assert_eq!(sections[0].page_number, 1);
        assert_eq!(sections[0].section_title.as_deref(), Some("Desde TOC"));
        assert_eq!(sections[1].page_number, 2);
        assert_eq!(sections[1].section_title.as_deref(), Some("Encabezado H2"));
        assert!(sections[1].content.contains("Segundo texto"));

        evict_cached_book(&epub_path);
    }

    #[test]
    fn raster_asset_byte_lru_evicts_least_recently_used_entries() {
        let mut cache = AssetByteCache::new(10);
        cache.insert("b", "1", 1, Some(1), "image/png", Arc::from(&[1u8; 4][..]));
        cache.insert("b", "2", 1, Some(1), "image/png", Arc::from(&[2u8; 4][..]));
        // Touch "1" so "2" becomes LRU.
        assert!(cache.get("b", "1", 1, Some(1)).is_some());
        cache.insert("b", "3", 1, Some(1), "image/png", Arc::from(&[3u8; 4][..]));
        assert!(cache.get("b", "1", 1, Some(1)).is_some());
        assert!(cache.get("b", "2", 1, Some(1)).is_none());
        assert!(cache.get("b", "3", 1, Some(1)).is_some());
        assert_eq!(cache.total_bytes, 8);

        cache.purge_session("b");
        assert_eq!(cache.total_bytes, 0);
        assert!(cache.entries.is_empty());
    }

    #[test]
    fn extract_html_plain_text_stays_linear_on_adversarial_unmatched_tags() {
        let mut markup = String::with_capacity(40_000);
        markup.push_str("<p>Inicio</p>");
        markup.push_str(&"<svg>".repeat(5_000));
        markup.push_str("hidden-payload");
        markup.push_str(&"</a>".repeat(5_000));
        let extracted = extract_html_plain_text(&markup, 1024);
        assert_eq!(extracted, "Inicio");

        let balanced = "<p>A</p><svg><script>bad</script></svg><p>B</p>";
        assert_eq!(extract_html_plain_text(balanced, 1024), "A B");

        // Unmatched closing skip tags must not underflow counters.
        let unmatched = "</svg></script><p>Visible</p>";
        assert_eq!(extract_html_plain_text(unmatched, 1024), "Visible");
    }

    #[test]
    fn index_deduplicates_spine_entries_and_enforces_aggregate_decompressed_cap() {
        let dir = TempDirGuard::new("spine_cap");
        let books_dir = dir.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let epub_path = books_dir.join("dup-spine.epub");

        let container = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="content.opf"/></rootfiles>
</container>"#;
        let opf = br#"<package>
  <metadata><dc:title>Dup Spine</dc:title></metadata>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
    <itemref idref="c1"/>
    <itemref idref="c1"/>
    <itemref idref="c2"/>
  </spine>
</package>"#;
        let ch1 = format!("<h1>Uno</h1><p>{}</p>", "a".repeat(200));
        let ch2 = format!("<h1>Dos</h1><p>{}</p>", "b".repeat(400));
        write_test_epub(
            &epub_path,
            &[
                ("META-INF/container.xml", container),
                ("content.opf", opf),
                ("c1.xhtml", ch1.as_bytes()),
                ("c2.xhtml", ch2.as_bytes()),
            ],
        );

        // Cap permits decompressing c1.xhtml once (220 bytes) across all 3 duplicate spine
        // entries, while halting before c2.xhtml (420 bytes) pushes aggregate past 300 bytes.
        let sections =
            extract_epub_index_sections_with_cap(&books_dir, "books/dup-spine.epub", 300).unwrap();
        assert_eq!(sections.len(), 3);
        assert_eq!(sections[0].page_number, 1);
        assert_eq!(sections[1].page_number, 2);
        assert_eq!(sections[2].page_number, 3);
        assert_eq!(sections[0].section_title.as_deref(), Some("Uno"));
        assert!(sections[0].content.contains(&"a".repeat(200)));
        evict_cached_book(&epub_path);
    }

    #[test]
    fn validate_epub_archive_structure_accepts_valid_and_rejects_invalid_or_bombs() {
        let dir = TempDirGuard::new("validate_struct");
        let valid_epub = dir.0.join("valid.epub");
        let container = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles>
</container>"#;
        let opf = br#"<package><metadata><dc:title>Ok</dc:title></metadata><manifest/><spine/></package>"#;
        write_test_epub(
            &valid_epub,
            &[
                ("META-INF/container.xml", container),
                ("OEBPS/content.opf", opf),
            ],
        );
        assert!(validate_epub_archive_structure(&valid_epub).is_ok());

        // Fake ZIP bytes.
        let fake = dir.0.join("fake.epub");
        fs::write(&fake, b"PK\x03\x04not-a-real-zip").unwrap();
        assert!(validate_epub_archive_structure(&fake).is_err());

        // Valid ZIP missing META-INF/container.xml (even if an .opf file is present).
        let no_container = dir.0.join("no_container.epub");
        write_test_epub(&no_container, &[("OEBPS/content.opf", opf)]);
        assert!(validate_epub_archive_structure(&no_container).is_err());

        // container.xml escaping archive root.
        let traversal = dir.0.join("traversal.epub");
        let bad_container = br#"<container><rootfiles><rootfile full-path="../secret.opf"/></rootfiles></container>"#;
        write_test_epub(
            &traversal,
            &[
                ("META-INF/container.xml", bad_container),
                ("OEBPS/content.opf", opf),
            ],
        );
        assert!(validate_epub_archive_structure(&traversal).is_err());

        // Excessive ZIP entry count (> MAX_EPUB_ZIP_ENTRIES).
        let too_many = dir.0.join("too_many.epub");
        {
            let f = File::create(&too_many).unwrap();
            let mut w = ZipWriter::new(f);
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            w.start_file("META-INF/container.xml", opts).unwrap();
            w.write_all(container).unwrap();
            w.start_file("OEBPS/content.opf", opts).unwrap();
            w.write_all(opf).unwrap();
            for i in 0..MAX_EPUB_ZIP_ENTRIES {
                w.start_file(format!("e/{i}"), opts).unwrap();
            }
            w.finish().unwrap();
        }
        assert!(validate_epub_archive_structure(&too_many).is_err());

        // High-ratio decompression bomb (> 120:1 with uncompressed > 1 MiB).
        let bomb = dir.0.join("bomb.epub");
        let zeros = vec![0u8; 2 * 1024 * 1024];
        write_test_epub(
            &bomb,
            &[
                ("META-INF/container.xml", container),
                ("OEBPS/content.opf", opf),
                ("OEBPS/text/bomb.xhtml", &zeros),
            ],
        );
        assert!(validate_epub_archive_structure(&bomb).is_err());
    }

    #[test]
    fn html4_entities_table_is_sorted_and_resolves_spanish_latin1() {
        for pair in HTML4_NAMED_ENTITIES.windows(2) {
            assert!(
                pair[0].0 < pair[1].0,
                "HTML4_NAMED_ENTITIES out of order: {} >= {}",
                pair[0].0,
                pair[1].0
            );
        }
        assert_eq!(decode_named_html_entity("ntilde"), Some("ñ"));
        assert_eq!(decode_named_html_entity("iacute"), Some("í"));
        assert_eq!(decode_named_html_entity("iquest"), Some("¿"));
        assert_eq!(decode_named_html_entity("aacute"), Some("á"));
        assert_eq!(decode_named_html_entity("amp"), Some("&"));
        assert_eq!(
            extract_html_plain_text(
                "<p>Epistemolog&iacute;a en Espa&ntilde;a &iquest;s&iacute;?</p>",
                200
            ),
            "Epistemología en España ¿sí?"
        );
    }

    #[test]
    fn resolve_zip_relative_path_handles_fragment_and_root_relative_hrefs() {
        assert_eq!(
            resolve_zip_relative_path("OEBPS/nav.xhtml", "#sec1").unwrap(),
            "OEBPS/nav.xhtml"
        );
        assert_eq!(
            resolve_zip_relative_path("OEBPS/nav.xhtml", "/OEBPS/text/ch1.xhtml").unwrap(),
            "OEBPS/text/ch1.xhtml"
        );
        assert_eq!(
            resolve_zip_relative_path("OEBPS/content.opf", "text/My%20Ch1.xhtml").unwrap(),
            "OEBPS/text/My Ch1.xhtml"
        );
    }

    #[test]
    fn nav_toc_and_ncx_preserve_nested_spans_and_cdata_and_skip_non_raster_cover() {
        let mut ch_map = HashMap::new();
        ch_map.insert("oebps/c1.xhtml".to_string(), 0i64);
        ch_map.insert("oebps/c2.xhtml".to_string(), 1i64);
        ch_map.insert("oebps/c3.xhtml".to_string(), 2i64);

        let nav = r#"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
          <body><nav epub:type="toc"><ol>
            <li><a href="c1.xhtml"><span class="num">1.</span> Intro</a></li>
            <li><a href="c2.xhtml"><span class="icon"></span>Chapter 2</a></li>
            <li><span><a href="c3.xhtml"><![CDATA[A & B]]></a></span></li>
          </ol></nav></body></html>"#;
        let nav_entries = parse_nav_toc(nav, "OEBPS/nav.xhtml", &ch_map);
        assert_eq!(nav_entries.len(), 3);
        assert_eq!(nav_entries[0].label, "1. Intro");
        assert_eq!(nav_entries[1].label, "Chapter 2");
        assert_eq!(nav_entries[2].label, "A & B");

        let ncx = r#"<ncx><navMap><navPoint id="p1" playOrder="1">
          <navLabel><text><![CDATA[Sección & Notas]]></text></navLabel>
          <content src="c1.xhtml"/>
        </navPoint></navMap></ncx>"#;
        let ncx_entries = parse_ncx_toc(ncx, "OEBPS/toc.ncx", &ch_map);
        assert_eq!(ncx_entries.len(), 1);
        assert_eq!(ncx_entries[0].label, "Sección & Notas");

        let dir = TempDirGuard::new("opf_encoded_and_cover");
        let books_dir = dir.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let epub_path = books_dir.join("encoded.epub");
        let container = br#"<container><rootfiles><rootfile full-path="My%20Book/content.opf"/></rootfiles></container>"#;
        let opf = br#"<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <dc:title>Test</dc:title>
            <meta name="cover" content="cover-xhtml"/>
          </metadata>
          <manifest>
            <item id="cover-xhtml" href="cover.xhtml" media-type="application/xhtml+xml"/>
            <item id="cover-img" href="images/cover.png" media-type="image/png"/>
            <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine><itemref idref="c1"/></spine>
        </package>"#;
        let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        write_test_epub(
            &epub_path,
            &[
                ("META-INF/container.xml", container),
                ("My Book/content.opf", opf),
                (
                    "My Book/cover.xhtml",
                    b"<html><body><img src='images/cover.png'/></body></html>",
                ),
                ("My Book/images/cover.png", png),
                ("My Book/c1.xhtml", b"<html><body><p>Hola</p></body></html>"),
            ],
        );
        let parsed = extract_epub_metadata(&books_dir, "books/encoded.epub").unwrap();
        assert_eq!(parsed.title.as_deref(), Some("Test"));
        assert!(parsed.has_cover);
    }
}
