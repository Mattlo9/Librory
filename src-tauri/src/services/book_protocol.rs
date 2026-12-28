use crate::services::epub::{
    read_epub_raster_asset_from_books_dir, try_get_cached_epub_raster_asset_from_books_dir,
};
use crate::services::storage::{
    acquire_protocol_read_permit, file_mtime_nanos, normalize_path_cache_key,
    validate_stored_book_for_open, MAX_BOOK_READ_BYTES,
};
use crate::validation::validate_book_relative_path;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::http::{header, HeaderMap, Method, Request, Response, StatusCode};
use tauri::Manager;

const PDF_HANDLE_CACHE_CAPACITY: usize = 8;
const MAX_PROTOCOL_RANGE_CHUNK_BYTES: u64 = 16 * 1024 * 1024; // 16 MiB

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ByteRangeSpec {
    Full,
    Partial { start: u64, end: u64 },
    Unsatisfiable,
}

struct CachedPdfHandle {
    books_dir_key: String,
    rel_path_key: String,
    canonical_path: PathBuf,
    canonical_key: String,
    file: Arc<File>,
    total_len: u64,
    mtime_nanos: Option<u128>,
    etag: String,
}

struct PdfHandleCache {
    entries: Vec<Arc<CachedPdfHandle>>,
}

impl PdfHandleCache {
    fn new() -> Self {
        Self {
            entries: Vec::with_capacity(PDF_HANDLE_CACHE_CAPACITY),
        }
    }

    fn get(&mut self, books_dir_key: &str, rel_path_key: &str) -> Option<Arc<CachedPdfHandle>> {
        let pos = self
            .entries
            .iter()
            .position(|e| e.books_dir_key == books_dir_key && e.rel_path_key == rel_path_key)?;
        let entry = self.entries.remove(pos);
        let cloned = Arc::clone(&entry);
        self.entries.push(entry);
        Some(cloned)
    }

    fn insert(&mut self, entry: Arc<CachedPdfHandle>) {
        self.entries.retain(|e| {
            !(e.books_dir_key == entry.books_dir_key && e.rel_path_key == entry.rel_path_key)
        });
        while self.entries.len() >= PDF_HANDLE_CACHE_CAPACITY {
            let _ = self.entries.remove(0);
        }
        self.entries.push(entry);
    }

    fn remove_key(&mut self, books_dir_key: &str, rel_path_key: &str) {
        self.entries
            .retain(|e| !(e.books_dir_key == books_dir_key && e.rel_path_key == rel_path_key));
    }

    fn evict_matching(&mut self, raw_key: &str, canonical_key: Option<&str>) {
        self.entries.retain(|e| {
            !(e.canonical_key == raw_key || canonical_key.is_some_and(|ck| e.canonical_key == ck))
        });
    }

    fn clear(&mut self) {
        self.entries.clear();
    }
}

static PDF_HANDLE_CACHE: OnceLock<Mutex<PdfHandleCache>> = OnceLock::new();

fn pdf_handle_cache() -> &'static Mutex<PdfHandleCache> {
    PDF_HANDLE_CACHE.get_or_init(|| Mutex::new(PdfHandleCache::new()))
}

/// Evicts any cached open PDF handle matching `path` (call before delete/rename on Windows).
pub fn evict_cached_book(path: &Path) {
    let raw_key = normalize_path_cache_key(path);
    let canonical_key = fs::canonicalize(path)
        .ok()
        .map(|p| normalize_path_cache_key(&p));
    let mut cache = pdf_handle_cache().lock().unwrap_or_else(|p| p.into_inner());
    cache.evict_matching(&raw_key, canonical_key.as_deref());
}

/// Evicts all cached open PDF handles (call before full-library restore directory swaps).
pub fn evict_all_cached_books() {
    let mut cache = pdf_handle_cache().lock().unwrap_or_else(|p| p.into_inner());
    cache.clear();
}

#[cfg(windows)]
fn read_exact_at(file: &File, mut offset: u64, mut buf: &mut [u8]) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        match file.seek_read(buf, offset) {
            Ok(0) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "Unexpected EOF reading PDF range",
                ));
            }
            Ok(n) => {
                offset = offset.saturating_add(n as u64);
                let rest = buf;
                buf = &mut rest[n..];
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(unix)]
fn read_exact_at(file: &File, mut offset: u64, mut buf: &mut [u8]) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    while !buf.is_empty() {
        match file.read_at(buf, offset) {
            Ok(0) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "Unexpected EOF reading PDF range",
                ));
            }
            Ok(n) => {
                offset = offset.saturating_add(n as u64);
                let rest = buf;
                buf = &mut rest[n..];
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(not(any(windows, unix)))]
fn read_exact_at(_file: &File, _offset: u64, _buf: &mut [u8]) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Positional file reads are unsupported on this platform",
    ))
}

fn weak_etag_matches(if_none_match: &str, current_etag: &str) -> bool {
    let current_opaque = current_etag.strip_prefix("W/").unwrap_or(current_etag);
    for raw_candidate in if_none_match.split(',') {
        let candidate = raw_candidate.trim();
        if candidate == "*" {
            return true;
        }
        let candidate_opaque = candidate.strip_prefix("W/").unwrap_or(candidate);
        if candidate_opaque == current_opaque {
            return true;
        }
    }
    false
}

fn if_range_matches_etag(if_range: &str, current_etag: &str) -> bool {
    let trimmed = if_range.trim();
    // RFC 9110 §13.1.5: If-Range requires strong comparison (weak validators never match).
    if trimmed.starts_with("W/") || current_etag.starts_with("W/") {
        return false;
    }
    trimmed == current_etag
}

fn normalize_rel_path_cache_key(relative_path: &str) -> String {
    #[cfg(windows)]
    {
        relative_path.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        relative_path.to_string()
    }
}

fn is_allowed_protocol_origin(origin: &str) -> bool {
    matches!(
        origin,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) || (cfg!(debug_assertions)
        && matches!(origin, "http://localhost:1420" | "http://127.0.0.1:1420"))
}

fn referer_has_allowed_origin(referer: &str) -> bool {
    let Ok(parsed) = url::Url::parse(referer) else {
        return false;
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let origin = match parsed.port() {
        Some(port) => format!("{}://{}:{}", parsed.scheme(), host, port),
        None => format!("{}://{}", parsed.scheme(), host),
    };
    is_allowed_protocol_origin(&origin)
}

fn authorize_protocol_request<'a>(
    method: &Method,
    headers: &'a HeaderMap,
) -> Result<Option<&'a str>, &'static str> {
    let validated_origin = match headers.get(header::ORIGIN) {
        Some(value) => {
            let origin = value.to_str().map_err(|_| "Origen inválido.")?;
            if !is_allowed_protocol_origin(origin) {
                return Err("Origen no permitido.");
            }
            Some(origin)
        }
        None => None,
    };

    let referer_allowed = match headers.get(header::REFERER) {
        Some(value) => {
            let referer = value.to_str().map_err(|_| "Referer inválido.")?;
            if !referer_has_allowed_origin(referer) {
                return Err("Referer no permitido.");
            }
            true
        }
        None => false,
    };

    if *method == Method::OPTIONS {
        return match validated_origin {
            Some(origin) => Ok(Some(origin)),
            None => Err("Origen requerido en solicitud preflight."),
        };
    }

    if validated_origin.is_none() {
        if let Some(sfs) = headers.get("sec-fetch-site") {
            let sfs_val = sfs
                .to_str()
                .map_err(|_| "Encabezado Sec-Fetch-Site inválido.")?;
            if sfs_val.eq_ignore_ascii_case("cross-site") {
                // In Windows WebView2, `<img src="http://librory-book.localhost/epub/...">`
                // from `http://tauri.localhost` omits `Origin` and sends `Sec-Fetch-Site: cross-site`
                // with an allowed `Referer` (or `Sec-Fetch-Mode: no-cors` + `Sec-Fetch-Dest: image`).
                // Because `Access-Control-Allow-Origin` is NOT emitted when `Origin` is absent,
                // pixel/body bytes remain unreadable cross-origin.
                let is_no_cors_image = headers
                    .get("sec-fetch-mode")
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|v| v.eq_ignore_ascii_case("no-cors"))
                    && headers
                        .get("sec-fetch-dest")
                        .and_then(|v| v.to_str().ok())
                        .is_some_and(|v| v.eq_ignore_ascii_case("image"));
                if !referer_allowed && !is_no_cors_image {
                    return Err("Solicitud cross-site no permitida.");
                }
            }
        }
    }

    Ok(validated_origin)
}

fn get_or_open_cached_pdf(
    books_dir: &Path,
    relative_path: &str,
) -> Result<Arc<CachedPdfHandle>, StatusCode> {
    let books_dir_key = normalize_path_cache_key(books_dir);
    let rel_path_key = normalize_rel_path_cache_key(relative_path);

    let maybe_cached = {
        let mut cache = pdf_handle_cache().lock().unwrap_or_else(|p| p.into_inner());
        cache.get(&books_dir_key, &rel_path_key)
    };

    if let Some(handle) = maybe_cached {
        if let Ok(meta) = fs::symlink_metadata(&handle.canonical_path) {
            if !meta.file_type().is_symlink()
                && meta.is_file()
                && meta.len() == handle.total_len
                && file_mtime_nanos(&meta) == handle.mtime_nanos
            {
                return Ok(handle);
            }
        }
        let mut cache = pdf_handle_cache().lock().unwrap_or_else(|p| p.into_inner());
        cache.remove_key(&books_dir_key, &rel_path_key);
    }

    let canonical = validate_stored_book_for_open(books_dir, relative_path)
        .map_err(|_| StatusCode::NOT_FOUND)?;
    let file = File::open(&canonical).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let meta = file
        .metadata()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if !meta.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }
    let total_len = meta.len();
    if total_len == 0 {
        return Err(StatusCode::NOT_FOUND);
    }
    if total_len > MAX_BOOK_READ_BYTES {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let mtime_nanos = file_mtime_nanos(&meta);
    let etag = format!("\"{total_len}-{}\"", mtime_nanos.unwrap_or(0));
    let canonical_key = normalize_path_cache_key(&canonical);

    let handle = Arc::new(CachedPdfHandle {
        books_dir_key,
        rel_path_key,
        canonical_path: canonical,
        canonical_key,
        file: Arc::new(file),
        total_len,
        mtime_nanos,
        etag,
    });

    let mut cache = pdf_handle_cache().lock().unwrap_or_else(|p| p.into_inner());
    cache.insert(Arc::clone(&handle));
    Ok(handle)
}

fn response_builder(
    status: StatusCode,
    allowed_origin: Option<&str>,
) -> tauri::http::response::Builder {
    let mut builder = Response::builder()
        .status(status)
        .header(header::VARY, "Origin")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            "Range, If-None-Match, If-Range",
        )
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag",
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    if let Some(origin) = allowed_origin {
        builder = builder.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    builder
}

fn empty_error_response(
    status: StatusCode,
    msg: &str,
    allowed_origin: Option<&str>,
) -> Response<Vec<u8>> {
    response_builder(status, allowed_origin)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn percent_decode_path(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim_start_matches('/');
    if trimmed.is_empty() {
        return Err("Ruta vacía.");
    }
    let bytes = trimmed.as_bytes();
    let mut decoded: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Codificación porcentual incompleta en la ruta.");
            }
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            let (Some(hi), Some(lo)) = (hi, lo) else {
                return Err("Caracteres hexadecimales inválidos en la ruta.");
            };
            let byte = ((hi << 4) | lo) as u8;
            if byte == 0 {
                return Err("Caracter nulo prohibido en la ruta.");
            }
            decoded.push(byte);
            i += 3;
        } else {
            if bytes[i] == 0 {
                return Err("Caracter nulo prohibido en la ruta.");
            }
            decoded.push(bytes[i]);
            i += 1;
        }
    }
    let out = String::from_utf8(decoded).map_err(|_| "Ruta UTF-8 inválida.")?;
    if out.contains('\\') || out.split('/').any(|seg| seg == "..") {
        return Err("Recorrido de directorios prohibido.");
    }
    Ok(out)
}

fn parse_strict_u64(raw: &str) -> Option<u64> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse::<u64>().ok()
}

pub fn parse_byte_range(range_header: Option<&str>, total_len: u64) -> ByteRangeSpec {
    let Some(raw_header) = range_header.map(str::trim).filter(|s| !s.is_empty()) else {
        return ByteRangeSpec::Full;
    };
    let Some(spec) = raw_header
        .get(.."bytes=".len())
        .filter(|prefix| prefix.eq_ignore_ascii_case("bytes="))
        .map(|_| raw_header["bytes=".len()..].trim())
    else {
        return ByteRangeSpec::Full;
    };

    if spec.contains(',') {
        return ByteRangeSpec::Unsatisfiable;
    }
    let Some((start_str, end_str)) = spec.split_once('-') else {
        return ByteRangeSpec::Unsatisfiable;
    };
    if total_len == 0 {
        return ByteRangeSpec::Unsatisfiable;
    }

    let start_trim = start_str.trim();
    let end_trim = end_str.trim();

    if start_trim.is_empty() {
        let Some(suffix) = parse_strict_u64(end_trim) else {
            return ByteRangeSpec::Unsatisfiable;
        };
        if suffix == 0 {
            return ByteRangeSpec::Unsatisfiable;
        }
        let capped_suffix = suffix.min(MAX_PROTOCOL_RANGE_CHUNK_BYTES);
        let start = total_len.saturating_sub(capped_suffix);
        return ByteRangeSpec::Partial {
            start,
            end: total_len - 1,
        };
    }

    let Some(start) = parse_strict_u64(start_trim) else {
        return ByteRangeSpec::Unsatisfiable;
    };
    if start >= total_len {
        return ByteRangeSpec::Unsatisfiable;
    }

    let max_chunk_end = start.saturating_add(MAX_PROTOCOL_RANGE_CHUNK_BYTES - 1);
    let end = if end_trim.is_empty() {
        max_chunk_end.min(total_len - 1)
    } else {
        let Some(parsed_end) = parse_strict_u64(end_trim) else {
            return ByteRangeSpec::Unsatisfiable;
        };
        if parsed_end < start {
            return ByteRangeSpec::Unsatisfiable;
        }
        parsed_end.min(max_chunk_end).min(total_len - 1)
    };

    ByteRangeSpec::Partial { start, end }
}

fn serve_pdf_from_books_dir(
    books_dir: &Path,
    relative_path: &str,
    method: &Method,
    range_header: Option<&str>,
    if_none_match: Option<&str>,
    if_range: Option<&str>,
    allowed_origin: Option<&str>,
) -> Response<Vec<u8>> {
    let Ok((_stem, ext)) = validate_book_relative_path(relative_path) else {
        return empty_error_response(
            StatusCode::NOT_FOUND,
            "Recurso PDF no encontrado.",
            allowed_origin,
        );
    };
    if ext != "pdf" {
        return empty_error_response(
            StatusCode::NOT_FOUND,
            "Solo se sirven PDFs en /books/.",
            allowed_origin,
        );
    }

    let _permit = if *method == Method::GET {
        match acquire_protocol_read_permit() {
            Some(permit) => Some(permit),
            None => {
                return empty_error_response(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Demasiadas lecturas concurrentes de libros. Reintenta en unos instantes.",
                    allowed_origin,
                );
            }
        }
    } else {
        None
    };

    let handle = match get_or_open_cached_pdf(books_dir, relative_path) {
        Ok(h) => h,
        Err(StatusCode::NOT_FOUND) => {
            return empty_error_response(
                StatusCode::NOT_FOUND,
                "Archivo PDF no disponible.",
                allowed_origin,
            );
        }
        Err(StatusCode::PAYLOAD_TOO_LARGE) => {
            return empty_error_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "El PDF excede el límite permitido (256 MB).",
                allowed_origin,
            );
        }
        Err(_) => {
            return empty_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "No se pudo abrir el PDF.",
                allowed_origin,
            );
        }
    };

    let total_len = handle.total_len;

    if let Some(inm) = if_none_match {
        if weak_etag_matches(inm, &handle.etag) {
            return response_builder(StatusCode::NOT_MODIFIED, allowed_origin)
                .header(header::ETAG, handle.etag.as_str())
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CACHE_CONTROL, "private, max-age=3600")
                .body(Vec::new())
                .unwrap_or_else(|_| Response::new(Vec::new()));
        }
    }

    let effective_range = match if_range {
        Some(tag) if !if_range_matches_etag(tag, &handle.etag) => ByteRangeSpec::Full,
        _ => parse_byte_range(range_header, total_len),
    };

    match effective_range {
        ByteRangeSpec::Unsatisfiable => {
            response_builder(StatusCode::RANGE_NOT_SATISFIABLE, allowed_origin)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::ETAG, handle.etag.as_str())
                .header(header::CONTENT_RANGE, format!("bytes */{total_len}"))
                .body(Vec::new())
                .unwrap_or_else(|_| Response::new(Vec::new()))
        }
        ByteRangeSpec::Partial { start, end } => {
            let slice_len = end - start + 1;
            let body = if *method == Method::HEAD {
                Vec::new()
            } else {
                let mut buf = vec![0u8; slice_len as usize];
                if read_exact_at(&handle.file, start, &mut buf).is_err() {
                    return empty_error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Error leyendo rango del PDF.",
                        allowed_origin,
                    );
                }
                buf
            };
            response_builder(StatusCode::PARTIAL_CONTENT, allowed_origin)
                .header(header::CONTENT_TYPE, "application/pdf")
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::ETAG, handle.etag.as_str())
                .header(header::CONTENT_LENGTH, slice_len.to_string())
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{total_len}"),
                )
                .header(header::CACHE_CONTROL, "private, max-age=3600")
                .body(body)
                .unwrap_or_else(|_| Response::new(Vec::new()))
        }
        ByteRangeSpec::Full => {
            let body = if *method == Method::HEAD {
                Vec::new()
            } else {
                let mut buf = vec![0u8; total_len as usize];
                if read_exact_at(&handle.file, 0, &mut buf).is_err() {
                    return empty_error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Error leyendo archivo PDF.",
                        allowed_origin,
                    );
                }
                buf
            };
            response_builder(StatusCode::OK, allowed_origin)
                .header(header::CONTENT_TYPE, "application/pdf")
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::ETAG, handle.etag.as_str())
                .header(header::CONTENT_LENGTH, total_len.to_string())
                .header(header::CACHE_CONTROL, "private, max-age=3600")
                .body(body)
                .unwrap_or_else(|_| Response::new(Vec::new()))
        }
    }
}

fn serve_epub_asset_from_books_dir(
    books_dir: &Path,
    stem: &str,
    zip_path: &str,
    method: &Method,
    allowed_origin: Option<&str>,
) -> Response<Vec<u8>> {
    let relative_epub = format!("books/{stem}.epub");
    if validate_book_relative_path(&relative_epub).is_err() {
        return empty_error_response(StatusCode::NOT_FOUND, "EPUB inválido.", allowed_origin);
    }
    let asset_res = if let Some(cached) =
        try_get_cached_epub_raster_asset_from_books_dir(books_dir, &relative_epub, zip_path)
    {
        Ok(cached)
    } else {
        let _permit = if *method == Method::GET {
            match acquire_protocol_read_permit() {
                Some(permit) => Some(permit),
                None => {
                    return empty_error_response(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "Demasiadas lecturas concurrentes de libros. Reintenta en unos instantes.",
                        allowed_origin,
                    );
                }
            }
        } else {
            None
        };
        read_epub_raster_asset_from_books_dir(books_dir, &relative_epub, zip_path)
    };
    match asset_res {
        Ok((bytes, mime)) => {
            let len = bytes.len();
            let body = if *method == Method::HEAD {
                Vec::new()
            } else {
                bytes
            };
            response_builder(StatusCode::OK, allowed_origin)
                .header(header::CONTENT_TYPE, mime)
                .header(header::CONTENT_LENGTH, len.to_string())
                .header(header::CACHE_CONTROL, "private, max-age=3600")
                .body(body)
                .unwrap_or_else(|_| Response::new(Vec::new()))
        }
        Err(_) => empty_error_response(
            StatusCode::NOT_FOUND,
            "Recurso raster de EPUB no disponible.",
            allowed_origin,
        ),
    }
}

fn dispatch_book_protocol_request(
    books_dir: &Path,
    request: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let method = request.method();
    let allowed_origin = match authorize_protocol_request(method, request.headers()) {
        Ok(origin) => origin,
        Err(msg) => return empty_error_response(StatusCode::FORBIDDEN, msg, None),
    };

    if *method == Method::OPTIONS {
        return response_builder(StatusCode::NO_CONTENT, allowed_origin)
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }
    if *method != Method::GET && *method != Method::HEAD {
        return empty_error_response(
            StatusCode::METHOD_NOT_ALLOWED,
            "Método no permitido.",
            allowed_origin,
        );
    }

    let Ok(decoded) = percent_decode_path(request.uri().path()) else {
        return empty_error_response(
            StatusCode::BAD_REQUEST,
            "Ruta de protocolo inválida.",
            allowed_origin,
        );
    };

    if decoded.starts_with("books/") {
        let headers = request.headers();
        let range_header = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
        let if_none_match = headers
            .get(header::IF_NONE_MATCH)
            .and_then(|v| v.to_str().ok());
        let if_range = headers.get(header::IF_RANGE).and_then(|v| v.to_str().ok());
        return serve_pdf_from_books_dir(
            books_dir,
            &decoded,
            method,
            range_header,
            if_none_match,
            if_range,
            allowed_origin,
        );
    }

    if let Some(rest) = decoded.strip_prefix("epub/") {
        if let Some((stem, asset_path)) = rest.split_once("/asset/") {
            return serve_epub_asset_from_books_dir(
                books_dir,
                stem,
                asset_path,
                method,
                allowed_origin,
            );
        }
    }

    empty_error_response(
        StatusCode::NOT_FOUND,
        "Ruta de recurso no encontrada.",
        allowed_origin,
    )
}

pub fn handle_book_protocol_request(
    app: &tauri::AppHandle,
    request: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let method = request.method();
    let allowed_origin = match authorize_protocol_request(method, request.headers()) {
        Ok(origin) => origin,
        Err(msg) => return empty_error_response(StatusCode::FORBIDDEN, msg, None),
    };
    if *method == Method::OPTIONS {
        return response_builder(StatusCode::NO_CONTENT, allowed_origin)
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }
    if *method != Method::GET && *method != Method::HEAD {
        return empty_error_response(
            StatusCode::METHOD_NOT_ALLOWED,
            "Método no permitido.",
            allowed_origin,
        );
    }

    let Ok(app_data) = app.path().app_data_dir() else {
        return empty_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Directorio de datos no disponible.",
            allowed_origin,
        );
    };
    dispatch_book_protocol_request(&app_data.join("books"), request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::epub;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "librory_proto_test_{}_{}",
                label,
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn decodes_percent_paths_and_blocks_traversal() {
        assert_eq!(
            percent_decode_path("/books%2Fabc-123.pdf").unwrap(),
            "books/abc-123.pdf"
        );
        assert_eq!(
            percent_decode_path("/epub/id-1/asset/OEBPS%2Fimages%2FCaf%C3%A9.png").unwrap(),
            "epub/id-1/asset/OEBPS/images/Café.png"
        );
        assert!(percent_decode_path("/books%2F..%2Flibrary.db").is_err());
        assert!(percent_decode_path("/books%5Cevil.pdf").is_err());
        assert!(percent_decode_path("/books/a%00b.pdf").is_err());
        assert!(percent_decode_path("/").is_err());
    }

    #[test]
    fn parses_rfc7233_byte_ranges_correctly() {
        assert_eq!(parse_byte_range(None, 100), ByteRangeSpec::Full);
        assert_eq!(
            parse_byte_range(Some("bytes=0-9"), 100),
            ByteRangeSpec::Partial { start: 0, end: 9 }
        );
        assert_eq!(
            parse_byte_range(Some("bytes=50-999"), 100),
            ByteRangeSpec::Partial { start: 50, end: 99 }
        );
        assert_eq!(
            parse_byte_range(Some("bytes=40-"), 100),
            ByteRangeSpec::Partial { start: 40, end: 99 }
        );
        assert_eq!(
            parse_byte_range(Some("bytes=-15"), 100),
            ByteRangeSpec::Partial { start: 85, end: 99 }
        );
        assert_eq!(
            parse_byte_range(Some("bytes=-200"), 100),
            ByteRangeSpec::Partial { start: 0, end: 99 }
        );
        assert_eq!(
            parse_byte_range(Some("bytes=100-120"), 100),
            ByteRangeSpec::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range(Some("bytes=50-10"), 100),
            ByteRangeSpec::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range(Some("bytes=-0"), 100),
            ByteRangeSpec::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range(Some("bytes=+0-5"), 100),
            ByteRangeSpec::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range(Some("bytes=0-+5"), 100),
            ByteRangeSpec::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range(Some("bytes=-+5"), 100),
            ByteRangeSpec::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range(Some("bytes=0-1, 2-3"), 100),
            ByteRangeSpec::Unsatisfiable
        );
        // Open-ended and oversized ranges are capped at 16 MiB per response.
        assert_eq!(
            parse_byte_range(Some("bytes=0-"), 20 * 1024 * 1024),
            ByteRangeSpec::Partial {
                start: 0,
                end: MAX_PROTOCOL_RANGE_CHUNK_BYTES - 1,
            }
        );
        assert_eq!(
            parse_byte_range(Some("bytes=0-20971519"), 20 * 1024 * 1024),
            ByteRangeSpec::Partial {
                start: 0,
                end: MAX_PROTOCOL_RANGE_CHUNK_BYTES - 1,
            }
        );
    }

    #[test]
    fn enforces_strict_origin_cors_and_empty_pdf_status() {
        let root = TempDirGuard::new("origin_cors");
        let books_dir = root.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let pdf_path = books_dir.join("cors-ok.pdf");
        fs::write(&pdf_path, b"%PDF-1.7\nbody").unwrap();
        let empty_pdf = books_dir.join("empty-book.pdf");
        fs::write(&empty_pdf, b"").unwrap();

        // Disallowed and null origins get 403 with NO Access-Control-Allow-Origin.
        for bad_origin in [
            "null",
            "https://evil.example",
            "http://tauri.localhost:9999",
        ] {
            let req = Request::builder()
                .method(Method::GET)
                .uri("/books/cors-ok.pdf")
                .header(header::ORIGIN, bad_origin)
                .body(Vec::new())
                .unwrap();
            let resp = dispatch_book_protocol_request(&books_dir, &req);
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
            assert!(resp
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .is_none());
            assert_eq!(resp.headers().get(header::VARY).unwrap(), "Origin");
        }

        // Absent Origin with Sec-Fetch-Site: cross-site and no allowed Referer/no-cors image is rejected.
        let cross_site_req = Request::builder()
            .method(Method::GET)
            .uri("/books/cors-ok.pdf")
            .header("sec-fetch-site", "cross-site")
            .body(Vec::new())
            .unwrap();
        let cross_resp = dispatch_book_protocol_request(&books_dir, &cross_site_req);
        assert_eq!(cross_resp.status(), StatusCode::FORBIDDEN);
        assert!(cross_resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none());

        // Evil Referer is rejected even with Sec-Fetch-Mode: no-cors + Sec-Fetch-Dest: image.
        let evil_ref_req = Request::builder()
            .method(Method::GET)
            .uri("/books/cors-ok.pdf")
            .header(header::REFERER, "https://evil.example/page")
            .header("sec-fetch-site", "cross-site")
            .header("sec-fetch-mode", "no-cors")
            .header("sec-fetch-dest", "image")
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            dispatch_book_protocol_request(&books_dir, &evil_ref_req).status(),
            StatusCode::FORBIDDEN
        );

        // Windows WebView2 subresource load (`Referer: http://tauri.localhost/` without Origin) succeeds
        // without emitting Access-Control-Allow-Origin.
        let webview_subresource_req = Request::builder()
            .method(Method::GET)
            .uri("/books/cors-ok.pdf")
            .header(header::REFERER, "http://tauri.localhost/")
            .header("sec-fetch-site", "cross-site")
            .header("sec-fetch-mode", "no-cors")
            .header("sec-fetch-dest", "image")
            .body(Vec::new())
            .unwrap();
        let webview_sub_resp = dispatch_book_protocol_request(&books_dir, &webview_subresource_req);
        assert_eq!(webview_sub_resp.status(), StatusCode::OK);
        assert!(webview_sub_resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none());

        // OPTIONS preflight requires an allowed Origin.
        let preflight_no_origin = Request::builder()
            .method(Method::OPTIONS)
            .uri("/books/cors-ok.pdf")
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            dispatch_book_protocol_request(&books_dir, &preflight_no_origin).status(),
            StatusCode::FORBIDDEN
        );
        let preflight_ok = Request::builder()
            .method(Method::OPTIONS)
            .uri("/books/cors-ok.pdf")
            .header(header::ORIGIN, "tauri://localhost")
            .body(Vec::new())
            .unwrap();
        let preflight_resp = dispatch_book_protocol_request(&books_dir, &preflight_ok);
        assert_eq!(preflight_resp.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            preflight_resp
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            "tauri://localhost"
        );
        assert_eq!(
            preflight_resp.headers().get(header::VARY).unwrap(),
            "Origin"
        );

        // Allowed Origin is reflected verbatim (never "*").
        let ok_req = Request::builder()
            .method(Method::GET)
            .uri("/books/cors-ok.pdf")
            .header(header::ORIGIN, "http://tauri.localhost")
            .body(Vec::new())
            .unwrap();
        let ok_resp = dispatch_book_protocol_request(&books_dir, &ok_req);
        assert_eq!(ok_resp.status(), StatusCode::OK);
        assert_eq!(
            ok_resp
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            "http://tauri.localhost"
        );
        assert_ne!(
            ok_resp
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            "*"
        );
        assert_eq!(ok_resp.headers().get(header::VARY).unwrap(), "Origin");

        // Absent Origin without cross-site Sec-Fetch-Site omits ACAO header.
        let no_origin_req = Request::builder()
            .method(Method::GET)
            .uri("/books/cors-ok.pdf")
            .body(Vec::new())
            .unwrap();
        let no_origin_resp = dispatch_book_protocol_request(&books_dir, &no_origin_req);
        assert_eq!(no_origin_resp.status(), StatusCode::OK);
        assert!(no_origin_resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none());

        // Dev origin allowed only in debug builds.
        let dev_req = Request::builder()
            .method(Method::GET)
            .uri("/books/cors-ok.pdf")
            .header(header::ORIGIN, "http://localhost:1420")
            .body(Vec::new())
            .unwrap();
        let dev_resp = dispatch_book_protocol_request(&books_dir, &dev_req);
        if cfg!(debug_assertions) {
            assert_eq!(dev_resp.status(), StatusCode::OK);
        } else {
            assert_eq!(dev_resp.status(), StatusCode::FORBIDDEN);
        }

        // Zero-byte PDF returns 404 (not 413).
        let empty_req = Request::builder()
            .method(Method::GET)
            .uri("/books/empty-book.pdf")
            .header(header::ORIGIN, "http://tauri.localhost")
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            dispatch_book_protocol_request(&books_dir, &empty_req).status(),
            StatusCode::NOT_FOUND
        );

        // Cache key preserves case on non-Windows filesystems.
        if cfg!(windows) {
            assert_eq!(
                normalize_rel_path_cache_key("books/AbC.pdf"),
                "books/abc.pdf"
            );
        } else {
            assert_eq!(
                normalize_rel_path_cache_key("books/AbC.pdf"),
                "books/AbC.pdf"
            );
        }

        evict_cached_book(&pdf_path);
    }

    #[test]
    fn serves_partial_and_full_pdf_responses_with_etag_and_if_range() {
        let root = TempDirGuard::new("pdf_range");
        let books_dir = root.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let pdf_path = books_dir.join("sample-id.pdf");
        let payload = b"%PDF-1.7\n0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
        fs::write(&pdf_path, payload).unwrap();

        let full = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            None,
            None,
            None,
            Some("http://tauri.localhost"),
        );
        assert_eq!(full.status(), StatusCode::OK);
        assert_eq!(full.body().as_slice(), payload);
        assert_eq!(full.headers().get(header::ACCEPT_RANGES).unwrap(), "bytes");
        let etag = full
            .headers()
            .get(header::ETAG)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert!(etag.starts_with('"') && etag.ends_with('"') && !etag.starts_with("W/"));

        // If-None-Match hits -> 304 Not Modified
        let not_mod = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            None,
            Some(&etag),
            None,
            Some("http://tauri.localhost"),
        );
        assert_eq!(not_mod.status(), StatusCode::NOT_MODIFIED);
        assert!(not_mod.body().is_empty());
        assert_eq!(not_mod.headers().get(header::ETAG).unwrap(), etag.as_str());

        let not_mod_list = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            None,
            Some(&format!("\"other\", {etag}")),
            None,
            Some("http://tauri.localhost"),
        );
        assert_eq!(not_mod_list.status(), StatusCode::NOT_MODIFIED);

        let not_mod_star = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            None,
            Some("*"),
            None,
            Some("http://tauri.localhost"),
        );
        assert_eq!(not_mod_star.status(), StatusCode::NOT_MODIFIED);

        let modified = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            None,
            Some("W/\"1-1\""),
            None,
            Some("http://tauri.localhost"),
        );
        assert_eq!(modified.status(), StatusCode::OK);
        assert_eq!(modified.body().as_slice(), payload);

        // Positional out-of-order range reads + matching If-Range
        let tail = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            Some("bytes=-4"),
            None,
            Some(&etag),
            Some("http://tauri.localhost"),
        );
        assert_eq!(tail.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(tail.body().as_slice(), b"WXYZ");

        let part = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            Some("bytes=9-18"),
            None,
            Some(&etag),
            Some("http://tauri.localhost"),
        );
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(part.body().as_slice(), b"0123456789");
        assert_eq!(
            part.headers().get(header::CONTENT_RANGE).unwrap(),
            &format!("bytes 9-18/{}", payload.len())
        );

        // Stale or weak If-Range falls back to 200 full body (RFC 9110 §13.1.5)
        let weak_if_range = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            Some("bytes=9-18"),
            None,
            Some(&format!("W/{etag}")),
            Some("http://tauri.localhost"),
        );
        assert_eq!(weak_if_range.status(), StatusCode::OK);
        assert_eq!(weak_if_range.body().as_slice(), payload);

        let stale_if_range = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            Some("bytes=9-18"),
            None,
            Some("\"999-999\""),
            Some("http://tauri.localhost"),
        );
        assert_eq!(stale_if_range.status(), StatusCode::OK);
        assert_eq!(stale_if_range.body().as_slice(), payload);

        let head = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::HEAD,
            Some("bytes=0-4"),
            None,
            None,
            Some("http://tauri.localhost"),
        );
        assert_eq!(head.status(), StatusCode::PARTIAL_CONTENT);
        assert!(head.body().is_empty());
        assert_eq!(head.headers().get(header::CONTENT_LENGTH).unwrap(), "5");

        let bad = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            Some("bytes=9999-"),
            None,
            None,
            Some("http://tauri.localhost"),
        );
        assert_eq!(bad.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        let missing_traversal = serve_pdf_from_books_dir(
            &books_dir,
            "books/../library.db",
            &Method::GET,
            None,
            None,
            None,
            Some("http://tauri.localhost"),
        );
        assert_eq!(missing_traversal.status(), StatusCode::NOT_FOUND);

        evict_cached_book(&pdf_path);
    }

    #[test]
    fn evict_releases_pdf_and_epub_handles_for_immediate_windows_delete() {
        let root = TempDirGuard::new("evict_delete");
        let books_dir = root.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();

        let pdf_path = books_dir.join("evict-me.pdf");
        let pdf_payload = b"%PDF-1.7\n0123456789evict";
        fs::write(&pdf_path, pdf_payload).unwrap();

        let epub_path = books_dir.join("evict-me.epub");
        let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01";
        {
            let f = File::create(&epub_path).unwrap();
            let mut w = ZipWriter::new(f);
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            w.start_file("META-INF/container.xml", opts).unwrap();
            w.write_all(
                br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#,
            )
            .unwrap();
            w.start_file("content.opf", opts).unwrap();
            w.write_all(
                br#"<package><metadata><dc:title>Evict Book</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="img" href="img.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/></spine></package>"#,
            )
            .unwrap();
            w.start_file("c1.xhtml", opts).unwrap();
            w.write_all(b"<h1>Ch1</h1><p>Hello</p>").unwrap();
            w.start_file("img.png", opts).unwrap();
            w.write_all(png_bytes).unwrap();
            w.finish().unwrap();
        }

        // Warm BOTH PDF handle cache and EPUB session + raster asset caches.
        let pdf_resp = serve_pdf_from_books_dir(
            &books_dir,
            "books/evict-me.pdf",
            &Method::GET,
            Some("bytes=0-8"),
            None,
            None,
            Some("http://tauri.localhost"),
        );
        assert_eq!(pdf_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            epub::open_epub_book(&books_dir, "books/evict-me.epub")
                .unwrap()
                .chapter_count,
            1
        );
        assert!(
            epub::read_epub_chapter(&books_dir, "books/evict-me.epub", 0)
                .unwrap()
                .raw_markup
                .contains("Hello")
        );
        let asset_resp = serve_epub_asset_from_books_dir(
            &books_dir,
            "evict-me",
            "img.png",
            &Method::GET,
            Some("http://tauri.localhost"),
        );
        assert_eq!(asset_resp.status(), StatusCode::OK);
        assert_eq!(asset_resp.body().as_slice(), png_bytes);

        // Evict and immediately delete WITHOUT retry loops (fails on Windows if any handle leaks).
        evict_cached_book(&pdf_path);
        epub::evict_cached_book(&epub_path);
        fs::remove_file(&pdf_path).expect("PDF must delete immediately after eviction");
        fs::remove_file(&epub_path).expect("EPUB must delete immediately after eviction");
        assert!(!pdf_path.exists());
        assert!(!epub_path.exists());
    }

    #[test]
    fn pdf_handle_cache_is_bounded_to_capacity() {
        let mut cache = PdfHandleCache::new();
        let root = TempDirGuard::new("pdf_cap");
        let books_dir = root.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        for i in 0..10 {
            let path = books_dir.join(format!("cap-{i}.pdf"));
            fs::write(&path, b"%PDF-1.7\ncap-test").unwrap();
            let file = Arc::new(File::open(&path).unwrap());
            cache.insert(Arc::new(CachedPdfHandle {
                books_dir_key: "k".to_string(),
                rel_path_key: format!("books/cap-{i}.pdf"),
                canonical_path: path.clone(),
                canonical_key: normalize_path_cache_key(&path),
                file,
                total_len: 17,
                mtime_nanos: None,
                etag: "W/\"17-0\"".to_string(),
            }));
        }
        assert_eq!(cache.entries.len(), PDF_HANDLE_CACHE_CAPACITY);
        assert!(cache.get("k", "books/cap-0.pdf").is_none());
        assert!(cache.get("k", "books/cap-1.pdf").is_none());
        assert!(cache.get("k", "books/cap-9.pdf").is_some());
    }
}
