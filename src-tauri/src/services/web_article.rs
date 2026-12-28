use crate::error::AppError;
use crate::services::epub::detect_raster_mime_from_bytes;
use crate::services::storage::{restrict_dir_permissions, restrict_file_permissions, retry_fs_op};
use crate::time;
use crate::validation::{
    ensure_not_symlink, is_forbidden_ssrf_ip, normalize_article_source_url, validate_item_id,
    validate_web_fetch_url,
};
use futures_util::stream::{self, StreamExt};
use quick_xml::events::Event;
use quick_xml::reader::Reader;
use quick_xml::XmlVersion;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{ACCEPT, CONTENT_TYPE, LOCATION};
use reqwest::redirect::Policy;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{BufWriter, Write};
use std::net::SocketAddr;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tauri::Manager;
use url::Url;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub const MAX_HTML_BYTES: usize = 6 * 1024 * 1024; // 6 MiB
pub const MAX_BODY_XHTML_BYTES: usize = 4 * 1024 * 1024; // 4 MiB
pub const MAX_EMBEDDED_IMAGES: usize = 24;
pub const MAX_SINGLE_IMAGE_BYTES: usize = 5 * 1024 * 1024; // 5 MiB
pub const MAX_TOTAL_IMAGES_BYTES: usize = 25 * 1024 * 1024; // 25 MiB
pub const MAX_TOC_ENTRIES: usize = 200;
const MAX_REDIRECTS: usize = 6;
const IMAGE_FETCH_CONCURRENCY: usize = 4;
const MAX_HTML_FETCH_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_IMAGE_FETCH_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_SANITIZE_BODY_DEPTH: usize = 64;
const MAX_SANITIZE_BODY_EVENTS: usize = 100_000;
const MAX_SANITIZE_OUTPUT_BYTES: usize = MAX_BODY_XHTML_BYTES * 2;
const MAX_SITE_NAME_CHARS: usize = 128;
const MAX_PUBLISHED_AT_CHARS: usize = 64;
const USER_AGENT: &str =
    "Mozilla/5.0 (compatible; Librory/0.13; +https://github.com/Mattlo9/Librory)";

static RUSTLS_INIT: OnceLock<()> = OnceLock::new();

fn ensure_rustls_provider() {
    RUSTLS_INIT.get_or_init(|| {
        // Reuse the pure-Rust/ring crypto provider already locked by Tauri deps
        // instead of pulling `aws-lc-sys` (CMake/NASM build dependency).
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

/// Custom DNS resolver that blocks any host resolving to loopback, private,
/// link-local, metadata, multicast, NAT64, or reserved IP ranges.
struct SsrfSafeDnsResolver;

impl Resolve for SsrfSafeDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let resolved: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|_| {
                    Box::new(std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        "No se pudo resolver el dominio solicitado.",
                    )) as Box<dyn std::error::Error + Send + Sync>
                })?
                .collect();
            if resolved.is_empty() {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "El dominio no devolvió direcciones IP válidas.",
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            if resolved.iter().any(|addr| is_forbidden_ssrf_ip(addr.ip())) {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Bloqueado por seguridad: el host resuelve a una dirección IP privada o local.",
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            let iter: Addrs = Box::new(resolved.into_iter());
            Ok(iter)
        })
    }
}

static SHARED_HTTP_CLIENT: OnceLock<Client> = OnceLock::new();

fn get_ssrf_safe_client() -> Result<&'static Client, AppError> {
    if let Some(client) = SHARED_HTTP_CLIENT.get() {
        return Ok(client);
    }
    ensure_rustls_provider();
    let built = Client::builder()
        .no_proxy()
        .dns_resolver(Arc::new(SsrfSafeDnsResolver))
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|_| AppError::internal("No se pudo inicializar el cliente HTTP seguro."))?;
    Ok(SHARED_HTTP_CLIENT.get_or_init(|| built))
}

struct HashingWriter<W: Write> {
    inner: W,
    hasher: Sha256,
    bytes_written: u64,
}

impl<W: Write> HashingWriter<W> {
    fn new(inner: W) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
            bytes_written: 0,
        }
    }

    fn finish(self) -> (W, String, u64) {
        (
            self.inner,
            hex::encode(self.hasher.finalize()),
            self.bytes_written,
        )
    }
}

impl<W: Write> Write for HashingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.hasher.update(&buf[..n]);
        self.bytes_written = self.bytes_written.saturating_add(n as u64);
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FetchedWebPage {
    pub requested_url: String,
    pub final_url: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub status_code: u16,
    pub content_type: String,
    pub html: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub byte_length: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct WebArticleTocEntry {
    pub id: String,
    pub label: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub depth: u8,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SaveWebArticleEpubInput {
    pub item_id: String,
    pub title: String,
    pub author: String,
    pub site_name: Option<String>,
    pub source_url: Option<String>,
    pub published_at: Option<String>,
    pub language: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub reading_minutes: Option<i64>,
    pub body_xhtml: String,
    pub image_urls: Vec<String>,
    pub cover_image_url: Option<String>,
    pub toc_entries: Vec<WebArticleTocEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SavedWebArticleEpubReport {
    pub item_id: String,
    pub file_path: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub file_size: u64,
    pub file_hash: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub embedded_images: u32,
    #[cfg_attr(test, ts(type = "number"))]
    pub failed_images: u32,
    pub has_cover: bool,
}

struct FetchedBytes {
    final_url: Url,
    status_code: u16,
    content_type: String,
    bytes: Vec<u8>,
}

fn url_path_has_extension(url: &Url, ext: &str) -> bool {
    let path_lower = url.path().to_ascii_lowercase();
    path_lower.ends_with(ext)
}

fn status_error_message(status: StatusCode) -> String {
    match status.as_u16() {
        401 | 403 => format!(
            "El sitio bloqueó el acceso (HTTP {}). Puede requerir inicio de sesión, paywall o protección anti-bot. Usa la pestaña «Pegar contenido» para guardarlo manualmente.",
            status.as_u16()
        ),
        404 | 410 => format!(
            "No se encontró la página solicitada (HTTP {}). Verifica la URL.",
            status.as_u16()
        ),
        429 => "El sitio limitó temporalmente las solicitudes (HTTP 429). Inténtalo más tarde o usa «Pegar contenido».".to_string(),
        500..=599 => format!(
            "El servidor devolvió un error temporal (HTTP {}). Inténtalo más tarde.",
            status.as_u16()
        ),
        code => format!(
            "No se pudo descargar la página (HTTP {code}). Puedes usar la pestaña «Pegar contenido» como alternativa."
        ),
    }
}

fn map_reqwest_error(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        "Tiempo de espera agotado al conectar con el sitio web.".to_string()
    } else if err.is_connect() {
        let detail = err.to_string().to_lowercase();
        if detail.contains("privada") || detail.contains("bloqueado") {
            "Bloqueado por seguridad: no se permite descargar desde direcciones privadas o locales."
                .to_string()
        } else {
            "No se pudo establecer conexión con el sitio web.".to_string()
        }
    } else {
        "No se pudo descargar el contenido desde la URL proporcionada.".to_string()
    }
}

fn ensure_standard_web_port(url: &Url) -> Result<(), AppError> {
    if !matches!(url.port(), None | Some(80) | Some(443)) {
        return Err(AppError::validation(
            "Por seguridad, solo se permiten los puertos HTTP/HTTPS estándar (80 y 443).",
        ));
    }
    Ok(())
}

fn ensure_no_scheme_downgrade(from: &Url, to: &Url) -> Result<(), AppError> {
    if from.scheme() == "https" && to.scheme() == "http" {
        return Err(AppError::validation(
            "Redirección insegura bloqueada: no se permite degradar HTTPS a HTTP.",
        ));
    }
    Ok(())
}

fn content_type_essence(content_type: &str) -> String {
    content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

fn is_allowed_html_media_type(media_type: &str) -> bool {
    matches!(
        media_type,
        "" | "text/html" | "application/xhtml+xml" | "application/xml"
    )
}

async fn fetch_bytes_with_redirects(
    client: &Client,
    initial_url: &str,
    max_bytes: usize,
    total_timeout: Duration,
    accept_header: &str,
    expect_html: bool,
) -> Result<FetchedBytes, AppError> {
    let deadline = Instant::now() + total_timeout;
    let mut current_url = validate_web_fetch_url(initial_url).map_err(AppError::validation)?;
    ensure_standard_web_port(&current_url)?;

    if expect_html {
        if url_path_has_extension(&current_url, ".pdf") {
            return Err(AppError::validation(
                "Esta URL apunta a un archivo PDF directo. Descárgalo en tu equipo e impórtalo con «Importar PDF / EPUB».",
            ));
        }
        if url_path_has_extension(&current_url, ".epub") {
            return Err(AppError::validation(
                "Esta URL apunta a un archivo EPUB directo. Descárgalo en tu equipo e impórtalo con «Importar PDF / EPUB».",
            ));
        }
    }

    for hop in 0..=MAX_REDIRECTS {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(AppError::io(
                "Tiempo de espera agotado al conectar con el sitio web.",
            ));
        }

        let response = client
            .get(current_url.clone())
            .timeout(remaining)
            .header(ACCEPT, accept_header)
            .send()
            .await
            .map_err(|err| AppError::io(map_reqwest_error(&err)))?;

        let status = response.status();
        if matches!(
            status,
            StatusCode::MOVED_PERMANENTLY
                | StatusCode::FOUND
                | StatusCode::SEE_OTHER
                | StatusCode::TEMPORARY_REDIRECT
                | StatusCode::PERMANENT_REDIRECT
        ) {
            if hop == MAX_REDIRECTS {
                return Err(AppError::validation(
                    "Demasiadas redirecciones al intentar descargar el recurso.",
                ));
            }
            let Some(loc_raw) = response
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                return Err(AppError::validation(
                    "El servidor devolvió una redirección sin destino válido.",
                ));
            };
            let next_url = current_url
                .join(loc_raw)
                .map_err(|_| AppError::validation("Redirección hacia una URL inválida."))?;
            ensure_no_scheme_downgrade(&current_url, &next_url)?;
            let validated_next =
                validate_web_fetch_url(next_url.as_str()).map_err(AppError::validation)?;
            ensure_standard_web_port(&validated_next)?;
            current_url = validated_next;
            continue;
        }

        let content_type = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .trim()
            .to_string();
        let media_type = content_type_essence(&content_type);

        if expect_html {
            if media_type == "application/pdf" || url_path_has_extension(&current_url, ".pdf") {
                return Err(AppError::validation(
                    "Esta URL apunta a un archivo PDF directo. Descárgalo en tu equipo e impórtalo con «Importar PDF / EPUB».",
                ));
            }
            if media_type == "application/epub+zip" || url_path_has_extension(&current_url, ".epub")
            {
                return Err(AppError::validation(
                    "Esta URL apunta a un archivo EPUB directo. Descárgalo en tu equipo e impórtalo con «Importar PDF / EPUB».",
                ));
            }
            if !status.is_success() {
                return Err(AppError::validation(status_error_message(status)));
            }
            if !is_allowed_html_media_type(&media_type) {
                return Err(AppError::validation(format!(
                    "El tipo de contenido no corresponde a una página web legible ({content_type})."
                )));
            }
        } else if !status.is_success() {
            return Err(AppError::io(format!(
                "No se pudo descargar la imagen (HTTP {}).",
                status.as_u16()
            )));
        }

        if let Some(len) = response.content_length() {
            if len > max_bytes as u64 {
                return Err(AppError::validation(
                    "El recurso excede el tamaño máximo permitido para lectura offline.",
                ));
            }
        }

        let mut bytes = Vec::with_capacity(
            response
                .content_length()
                .map(|l| (l as usize).min(max_bytes))
                .unwrap_or(16 * 1024),
        );
        let mut resp = response;
        loop {
            let chunk_remaining = deadline.saturating_duration_since(Instant::now());
            if chunk_remaining.is_zero() {
                return Err(AppError::io(
                    "Tiempo de espera agotado al descargar el recurso.",
                ));
            }
            let next_chunk = tokio::time::timeout(chunk_remaining, resp.chunk())
                .await
                .map_err(|_| AppError::io("Tiempo de espera agotado al descargar el recurso."))?
                .map_err(|err| AppError::io(map_reqwest_error(&err)))?;
            let Some(chunk) = next_chunk else {
                break;
            };
            if bytes.len().saturating_add(chunk.len()) > max_bytes {
                return Err(AppError::validation(
                    "El recurso excede el tamaño máximo permitido para lectura offline.",
                ));
            }
            bytes.extend_from_slice(&chunk);
        }

        return Ok(FetchedBytes {
            final_url: current_url,
            status_code: status.as_u16(),
            content_type,
            bytes,
        });
    }

    Err(AppError::validation(
        "Demasiadas redirecciones al intentar descargar el recurso.",
    ))
}

fn decode_windows_1252(bytes: &[u8]) -> String {
    const CP1252_MAP: [char; 32] = [
        '\u{20AC}', '\u{FFFD}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}',
        '\u{2021}', '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{FFFD}',
        '\u{017D}', '\u{FFFD}', '\u{FFFD}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}',
        '\u{2022}', '\u{2013}', '\u{2014}', '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}',
        '\u{0153}', '\u{FFFD}', '\u{017E}', '\u{0178}',
    ];
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        if (0x80..=0x9F).contains(&b) {
            out.push(CP1252_MAP[(b - 0x80) as usize]);
        } else {
            out.push(b as char);
        }
    }
    out
}

fn extract_meta_charset(bytes: &[u8]) -> Option<String> {
    let scan_len = bytes.len().min(4096);
    let head = String::from_utf8_lossy(&bytes[..scan_len]).to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = head[pos..].find("<meta") {
        let start = pos + rel;
        let after = start + 5;
        let next_ch = head.as_bytes().get(after).copied();
        if !matches!(next_ch, Some(b' ' | b'\t' | b'\r' | b'\n' | b'/')) {
            pos = after;
            continue;
        }
        let Some(end_rel) = head[after..].find('>') else {
            break;
        };
        let tag = &head[after..after + end_rel];
        if let Some(cs_idx) = tag.find("charset") {
            let tail = tag[cs_idx + 7..].trim_start();
            if let Some(after_eq) = tail.strip_prefix('=') {
                let val_start = after_eq.trim_start();
                let unquoted = val_start
                    .strip_prefix('"')
                    .or_else(|| val_start.strip_prefix('\''))
                    .unwrap_or(val_start);
                let token: String = unquoted
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                    .collect();
                if !token.is_empty() {
                    return Some(token);
                }
            }
        }
        pos = after + end_rel + 1;
    }
    None
}

fn is_latin_or_cp1252_charset(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.contains("iso-8859-1")
        || lower.contains("iso8859-1")
        || lower.contains("latin1")
        || lower.contains("latin-1")
        || lower.contains("windows-1252")
        || lower.contains("cp1252")
}

fn decode_html_bytes(bytes: &[u8], content_type: &str) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if is_latin_or_cp1252_charset(content_type) {
        return decode_windows_1252(bytes);
    }
    if let Some(meta_charset) = extract_meta_charset(bytes) {
        if is_latin_or_cp1252_charset(&meta_charset) {
            return decode_windows_1252(bytes);
        }
    }
    match std::str::from_utf8(bytes) {
        Ok(utf8) => utf8.to_string(),
        Err(_) => decode_windows_1252(bytes),
    }
}

fn raster_extension_for_mime(mime: &str) -> Option<&'static str> {
    match mime {
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/webp" => Some("webp"),
        "image/gif" => Some("gif"),
        "image/avif" => Some("avif"),
        _ => None,
    }
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '\0' | '\u{FFFE}' | '\u{FFFF}' => {}
            c if c.is_control() && c != '\n' && c != '\r' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

fn truncate_clean_text(raw: &str, max_chars: usize) -> String {
    raw.trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(max_chars)
        .collect()
}

fn canonical_allowed_article_tag(tag: &str) -> Option<&'static str> {
    match tag {
        "h1" => Some("h1"),
        "h2" => Some("h2"),
        "h3" => Some("h3"),
        "h4" => Some("h4"),
        "h5" => Some("h5"),
        "h6" => Some("h6"),
        "p" => Some("p"),
        "blockquote" => Some("blockquote"),
        "pre" => Some("pre"),
        "code" => Some("code"),
        "ul" => Some("ul"),
        "ol" => Some("ol"),
        "li" => Some("li"),
        "dl" => Some("dl"),
        "dt" => Some("dt"),
        "dd" => Some("dd"),
        "figure" => Some("figure"),
        "figcaption" => Some("figcaption"),
        "table" => Some("table"),
        "thead" => Some("thead"),
        "tbody" => Some("tbody"),
        "tfoot" => Some("tfoot"),
        "tr" => Some("tr"),
        "th" => Some("th"),
        "td" => Some("td"),
        "hr" => Some("hr"),
        "br" => Some("br"),
        "a" => Some("a"),
        "em" => Some("em"),
        "strong" => Some("strong"),
        "b" => Some("b"),
        "i" => Some("i"),
        "u" => Some("u"),
        "s" => Some("s"),
        "del" => Some("del"),
        "ins" => Some("ins"),
        "sub" => Some("sub"),
        "sup" => Some("sup"),
        "small" => Some("small"),
        "mark" => Some("mark"),
        "abbr" => Some("abbr"),
        "cite" => Some("cite"),
        "q" => Some("q"),
        "time" => Some("time"),
        "kbd" => Some("kbd"),
        "samp" => Some("samp"),
        "var" => Some("var"),
        "span" => Some("span"),
        "div" => Some("div"),
        "section" => Some("section"),
        "article" => Some("article"),
        "aside" => Some("aside"),
        "header" => Some("header"),
        "footer" => Some("footer"),
        "img" => Some("img"),
        "caption" => Some("caption"),
        "colgroup" => Some("colgroup"),
        "col" => Some("col"),
        _ => None,
    }
}

fn is_drop_subtree_tag(tag: &str) -> bool {
    matches!(
        tag,
        "script"
            | "style"
            | "iframe"
            | "object"
            | "embed"
            | "applet"
            | "svg"
            | "math"
            | "annotation-xml"
            | "form"
            | "input"
            | "button"
            | "textarea"
            | "select"
            | "option"
            | "optgroup"
            | "fieldset"
            | "noscript"
            | "template"
            | "base"
            | "meta"
            | "link"
            | "head"
            | "title"
            | "audio"
            | "video"
            | "source"
            | "track"
            | "canvas"
            | "xmp"
            | "noembed"
            | "noframes"
            | "plaintext"
            | "frame"
            | "frameset"
            | "dialog"
            | "marquee"
            | "portal"
    )
}

fn is_void_article_tag(tag: &str) -> bool {
    matches!(tag, "br" | "hr" | "img" | "col")
}

fn is_safe_article_id(val: &str) -> bool {
    let bytes = val.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_alphabetic()
        && bytes[1..]
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
}

fn is_safe_lang_attr(val: &str) -> bool {
    let bytes = val.as_bytes();
    (2..=20).contains(&bytes.len())
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'-')
}

fn is_safe_datetime_attr(val: &str) -> bool {
    !val.is_empty()
        && val.len() <= 64
        && val.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'-' | b':' | b'+' | b'.' | b'T' | b'Z' | b' ')
        })
}

fn is_valid_image_placeholder(src: &str) -> bool {
    src.strip_prefix("__LIBRORY_IMG_")
        .and_then(|rest| rest.strip_suffix("__"))
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
}

fn is_safe_epub_image_rel_path(path: &str) -> bool {
    let Some(filename) = path.strip_prefix("../images/") else {
        return false;
    };
    !filename.is_empty()
        && filename.len() <= 64
        && !filename.contains("..")
        && filename
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn parse_bounded_positive_int(raw: &str, max: i32) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let val: i32 = trimmed.parse().ok()?;
    if (1..=max).contains(&val) {
        Some(val.to_string())
    } else {
        None
    }
}

fn parse_bounded_signed_int(raw: &str, min: i32, max: i32) -> Option<String> {
    let trimmed = raw.trim();
    let rest = trimmed.strip_prefix('-').unwrap_or(trimmed);
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let val: i32 = trimmed.parse().ok()?;
    if (min..=max).contains(&val) {
        Some(val.to_string())
    } else {
        None
    }
}

fn decode_safe_article_entity(name: &str) -> Option<&'static str> {
    crate::services::epub::decode_named_html_entity(name)
}

fn push_escaped_general_ref(out: &mut String, r: &quick_xml::events::BytesRef<'_>) {
    if let Ok(Some(ch)) = r.resolve_char_ref() {
        let mut buf = [0u8; 4];
        out.push_str(&xml_escape(ch.encode_utf8(&mut buf)));
        return;
    }
    if let Some(decoded) = decode_safe_article_entity(r.as_ref()) {
        out.push_str(&xml_escape(decoded));
    }
}

/// Sanitizes attributes for an allowlisted article tag.
/// Returns `Ok(Some(formatted_attrs))` to emit, or `Ok(None)` when a required
/// attribute (`img src` or `a href`) is missing, duplicated, or unsafe.
fn sanitize_element_attributes(
    tag: &'static str,
    elem: &quick_xml::events::BytesStart<'_>,
    valid_image_map: &HashMap<String, String>,
) -> Result<Option<String>, AppError> {
    let mut attrs_out = String::new();
    let mut seen_attrs: HashSet<String> = HashSet::new();
    let mut has_valid_href = false;
    let mut has_valid_src = false;

    for attr_res in elem.attributes() {
        let attr = attr_res
            .map_err(|_| AppError::validation("Atributo XHTML malformado en el artículo."))?;
        let key = attr.key.as_ref();
        // Reject namespace-prefixed attributes (e.g., xlink:href, xml:base).
        if key.contains(':') {
            continue;
        }
        let key = key.to_ascii_lowercase();
        let val = attr
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|_| AppError::validation("Valor de atributo XHTML inválido."))?;
        let trimmed = val.trim();

        // Reject duplicate critical link/image attributes to prevent parser differentials.
        if !seen_attrs.insert(key.clone()) {
            if (tag == "a" && key == "href") || (tag == "img" && key == "src") {
                return Ok(None);
            }
            continue;
        }

        match (tag, key.as_str()) {
            (_, "id") => {
                if is_safe_article_id(trimmed) {
                    attrs_out.push_str(" id=\"");
                    attrs_out.push_str(trimmed);
                    attrs_out.push('"');
                }
            }
            (_, "lang") => {
                if is_safe_lang_attr(trimmed) {
                    attrs_out.push_str(" lang=\"");
                    attrs_out.push_str(trimmed);
                    attrs_out.push('"');
                }
            }
            (_, "dir") => {
                let lower = trimmed.to_ascii_lowercase();
                if matches!(lower.as_str(), "ltr" | "rtl" | "auto") {
                    attrs_out.push_str(" dir=\"");
                    attrs_out.push_str(&lower);
                    attrs_out.push('"');
                }
            }
            ("a", "href") => {
                if let Some(frag) = trimmed.strip_prefix('#') {
                    if is_safe_article_id(frag) {
                        attrs_out.push_str(" href=\"#");
                        attrs_out.push_str(frag);
                        attrs_out.push('"');
                        has_valid_href = true;
                    } else {
                        return Ok(None);
                    }
                } else if let Ok(validated) = crate::validation::validate_external_http_url(trimmed)
                {
                    attrs_out.push_str(" href=\"");
                    attrs_out.push_str(&xml_escape(validated.as_str()));
                    attrs_out.push('"');
                    has_valid_href = true;
                } else {
                    return Ok(None);
                }
            }
            ("a", "title") | ("img", "title") => {
                let clean = truncate_clean_text(trimmed, 300);
                if !clean.is_empty() {
                    attrs_out.push_str(" title=\"");
                    attrs_out.push_str(&xml_escape(&clean));
                    attrs_out.push('"');
                }
            }
            ("img", "src") => {
                if !is_valid_image_placeholder(trimmed) {
                    return Ok(None);
                }
                let Some(mapped) = valid_image_map.get(trimmed) else {
                    return Ok(None);
                };
                if !is_safe_epub_image_rel_path(mapped) {
                    return Ok(None);
                }
                attrs_out.push_str(" src=\"");
                attrs_out.push_str(&xml_escape(mapped));
                attrs_out.push('"');
                has_valid_src = true;
            }
            ("img", "alt") => {
                let clean = truncate_clean_text(trimmed, 400);
                if !clean.is_empty() {
                    attrs_out.push_str(" alt=\"");
                    attrs_out.push_str(&xml_escape(&clean));
                    attrs_out.push('"');
                }
            }
            ("img", "width") | ("img", "height") => {
                if let Some(num) = parse_bounded_positive_int(trimmed, 10_000) {
                    attrs_out.push(' ');
                    attrs_out.push_str(&key);
                    attrs_out.push_str("=\"");
                    attrs_out.push_str(&num);
                    attrs_out.push('"');
                }
            }
            ("td", "colspan") | ("td", "rowspan") | ("th", "colspan") | ("th", "rowspan") => {
                if let Some(num) = parse_bounded_positive_int(trimmed, 64) {
                    attrs_out.push(' ');
                    attrs_out.push_str(&key);
                    attrs_out.push_str("=\"");
                    attrs_out.push_str(&num);
                    attrs_out.push('"');
                }
            }
            ("ol", "start") => {
                if let Some(num) = parse_bounded_signed_int(trimmed, -10_000, 10_000) {
                    attrs_out.push_str(" start=\"");
                    attrs_out.push_str(&num);
                    attrs_out.push('"');
                }
            }
            ("time", "datetime") if is_safe_datetime_attr(trimmed) => {
                attrs_out.push_str(" datetime=\"");
                attrs_out.push_str(&xml_escape(trimmed));
                attrs_out.push('"');
            }
            _ => {}
        }
    }

    if tag == "a" && !has_valid_href {
        return Ok(None);
    }
    if tag == "img" && !has_valid_src {
        return Ok(None);
    }

    Ok(Some(attrs_out))
}

enum OpenFrameAction {
    Emit(&'static str),
    Unwrap,
    Drop,
    Void,
}

struct OpenFrame {
    raw_local: String,
    action: OpenFrameAction,
}

/// Strict Rust-side XHTML allowlist sanitizer and re-serializer backed by `quick-xml`.
/// Drops dangerous subtrees, strips DTDs/PIs/comments/prefixed elements, validates
/// every attribute, rewrites valid `__LIBRORY_IMG_N__` placeholders to `../images/...`,
/// drops failed or unknown `<img>` tags at token level, and emits guaranteed well-formed XHTML.
pub(crate) fn sanitize_article_body_xhtml(
    raw_xhtml: &str,
    valid_image_map: &HashMap<String, String>,
) -> Result<String, AppError> {
    if raw_xhtml.len() > MAX_BODY_XHTML_BYTES {
        return Err(AppError::validation(
            "El contenido del artículo supera el límite máximo permitido (4 MB).",
        ));
    }

    let mut reader = Reader::from_str(raw_xhtml);
    reader.config_mut().check_end_names = true;
    reader.config_mut().allow_unmatched_ends = false;
    reader.config_mut().allow_dangling_amp = false;

    let mut out = String::with_capacity(raw_xhtml.len().min(65_536));
    let mut open_stack: Vec<OpenFrame> = Vec::new();
    let mut drop_depth: usize = 0;
    let mut void_depth: usize = 0;
    let mut event_count: usize = 0;

    loop {
        if out.len() > MAX_SANITIZE_OUTPUT_BYTES {
            return Err(AppError::validation(
                "El contenido sanitizado del artículo excede el tamaño máximo permitido.",
            ));
        }

        let event = reader
            .read_event()
            .map_err(|_| AppError::validation("El contenido XHTML del artículo no es válido."))?;

        event_count += 1;
        if event_count > MAX_SANITIZE_BODY_EVENTS {
            return Err(AppError::validation(
                "El artículo contiene demasiados nodos HTML para procesarse de forma segura.",
            ));
        }

        match event {
            Event::Start(e) => {
                if open_stack.len() >= MAX_SANITIZE_BODY_DEPTH {
                    return Err(AppError::validation(
                        "El artículo excede la profundidad máxima de anidamiento permitida.",
                    ));
                }
                let local_lower = e.local_name().as_ref().to_ascii_lowercase();
                let is_prefixed = e.name().as_ref().contains(':');

                if drop_depth > 0 || void_depth > 0 {
                    drop_depth += 1;
                    open_stack.push(OpenFrame {
                        raw_local: local_lower,
                        action: OpenFrameAction::Drop,
                    });
                    continue;
                }

                if is_prefixed {
                    if is_drop_subtree_tag(&local_lower) {
                        drop_depth += 1;
                        open_stack.push(OpenFrame {
                            raw_local: local_lower,
                            action: OpenFrameAction::Drop,
                        });
                    } else {
                        open_stack.push(OpenFrame {
                            raw_local: local_lower,
                            action: OpenFrameAction::Unwrap,
                        });
                    }
                    continue;
                }

                if is_drop_subtree_tag(&local_lower) {
                    drop_depth += 1;
                    open_stack.push(OpenFrame {
                        raw_local: local_lower,
                        action: OpenFrameAction::Drop,
                    });
                    continue;
                }

                let Some(canonical_tag) = canonical_allowed_article_tag(&local_lower) else {
                    open_stack.push(OpenFrame {
                        raw_local: local_lower,
                        action: OpenFrameAction::Unwrap,
                    });
                    continue;
                };

                let Some(attrs) = sanitize_element_attributes(canonical_tag, &e, valid_image_map)?
                else {
                    if canonical_tag == "a" {
                        open_stack.push(OpenFrame {
                            raw_local: local_lower,
                            action: OpenFrameAction::Unwrap,
                        });
                    } else {
                        drop_depth += 1;
                        open_stack.push(OpenFrame {
                            raw_local: local_lower,
                            action: OpenFrameAction::Drop,
                        });
                    }
                    continue;
                };

                if is_void_article_tag(canonical_tag) {
                    out.push('<');
                    out.push_str(canonical_tag);
                    out.push_str(&attrs);
                    out.push_str("/>");
                    void_depth += 1;
                    open_stack.push(OpenFrame {
                        raw_local: local_lower,
                        action: OpenFrameAction::Void,
                    });
                } else {
                    out.push('<');
                    out.push_str(canonical_tag);
                    out.push_str(&attrs);
                    out.push('>');
                    open_stack.push(OpenFrame {
                        raw_local: local_lower,
                        action: OpenFrameAction::Emit(canonical_tag),
                    });
                }
            }
            Event::Empty(e) => {
                if drop_depth > 0 || void_depth > 0 {
                    continue;
                }
                if e.name().as_ref().contains(':') {
                    continue;
                }
                let local_lower = e.local_name().as_ref().to_ascii_lowercase();
                if is_drop_subtree_tag(&local_lower) {
                    continue;
                }
                let Some(canonical_tag) = canonical_allowed_article_tag(&local_lower) else {
                    continue;
                };
                let Some(attrs) = sanitize_element_attributes(canonical_tag, &e, valid_image_map)?
                else {
                    continue;
                };
                out.push('<');
                out.push_str(canonical_tag);
                out.push_str(&attrs);
                out.push_str("/>");
            }
            Event::End(e) => {
                let end_local = e.local_name().as_ref().to_ascii_lowercase();
                let Some(frame) = open_stack.pop() else {
                    return Err(AppError::validation(
                        "El contenido XHTML del artículo contiene una etiqueta de cierre sin abrir.",
                    ));
                };
                if frame.raw_local != end_local {
                    return Err(AppError::validation(
                        "El contenido XHTML del artículo contiene etiquetas desbalanceadas.",
                    ));
                }
                match frame.action {
                    OpenFrameAction::Emit(tag) => {
                        out.push_str("</");
                        out.push_str(tag);
                        out.push('>');
                    }
                    OpenFrameAction::Unwrap => {}
                    OpenFrameAction::Drop => {
                        drop_depth = drop_depth.saturating_sub(1);
                    }
                    OpenFrameAction::Void => {
                        void_depth = void_depth.saturating_sub(1);
                    }
                }
            }
            Event::Text(t) if drop_depth == 0 && void_depth == 0 => {
                out.push_str(&xml_escape(&t.xml10_content()));
            }
            Event::CData(c) if drop_depth == 0 && void_depth == 0 => {
                out.push_str(&xml_escape(&c));
            }
            Event::GeneralRef(r) if drop_depth == 0 && void_depth == 0 => {
                push_escaped_general_ref(&mut out, &r);
            }
            Event::DocType(_) | Event::PI(_) | Event::Comment(_) | Event::Decl(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }

    while let Some(frame) = open_stack.pop() {
        if let OpenFrameAction::Emit(tag) = frame.action {
            out.push_str("</");
            out.push_str(tag);
            out.push('>');
        }
    }

    Ok(out.trim().to_string())
}

fn sanitize_toc_anchor_id(raw: &str) -> Option<String> {
    let filtered: String = raw
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '_')
        .take(64)
        .collect();
    if filtered.is_empty() {
        None
    } else {
        Some(filtered)
    }
}

fn sanitize_lang_code(raw: Option<&str>) -> String {
    let Some(candidate) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return "es".to_string();
    };
    let clean: String = candidate
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-')
        .take(16)
        .collect();
    if clean.len() >= 2 {
        clean
    } else {
        "es".to_string()
    }
}

fn format_epub_modified_utc() -> String {
    let iso = time::utc_now_iso();
    if iso.len() >= 19 {
        format!("{}Z", &iso[..19])
    } else {
        "2026-01-01T00:00:00Z".to_string()
    }
}

/// Removes an `<img ...>` tag containing the given placeholder token in linear O(N) time,
/// respecting quoted attribute values so `alt="a > b"` does not terminate the tag early.
#[cfg(test)]
fn strip_failed_image_placeholder(xhtml: &str, placeholder: &str) -> String {
    let mut out = String::with_capacity(xhtml.len());
    let mut rest = xhtml;

    let find_tag_end = |s: &str| -> Option<usize> {
        let mut quote: Option<char> = None;
        for (idx, ch) in s.char_indices() {
            match quote {
                Some(q) if ch == q => quote = None,
                Some(_) => {}
                None if ch == '"' || ch == '\'' => quote = Some(ch),
                None if ch == '>' => return Some(idx),
                None => {}
            }
        }
        None
    };

    while let Some(pos) = rest.find(placeholder) {
        let before = &rest[..pos];
        let after = &rest[pos + placeholder.len()..];
        let img_start = before.rfind("<img").or_else(|| before.rfind("<IMG"));
        if let Some(start) = img_start {
            // Ensure no unquoted tag boundary `>` appeared between `<img` and the placeholder.
            if find_tag_end(&before[start..]).is_none() {
                let mut quote: Option<char> = None;
                for ch in before[start..].chars() {
                    match quote {
                        Some(q) if ch == q => quote = None,
                        Some(_) => {}
                        None if ch == '"' || ch == '\'' => quote = Some(ch),
                        None => {}
                    }
                }
                let end_scan = after;
                let mut rel_end = None;
                for (idx, ch) in end_scan.char_indices() {
                    match quote {
                        Some(q) if ch == q => quote = None,
                        Some(_) => {}
                        None if ch == '"' || ch == '\'' => quote = Some(ch),
                        None if ch == '>' => {
                            rel_end = Some(idx);
                            break;
                        }
                        None => {}
                    }
                }
                if let Some(end_idx) = rel_end {
                    out.push_str(&before[..start]);
                    rest = &after[end_idx + 1..];
                    continue;
                }
            }
        }
        out.push_str(before);
        out.push_str(placeholder);
        rest = after;
    }

    out.push_str(rest);
    out
}

fn build_nested_toc_ol(entries: &[WebArticleTocEntry]) -> String {
    let valid: Vec<(String, String, u8)> = entries
        .iter()
        .take(MAX_TOC_ENTRIES)
        .filter_map(|e| {
            let id = sanitize_toc_anchor_id(&e.id)?;
            let label = e.label.trim();
            if label.is_empty() {
                return None;
            }
            let truncated: String = label.chars().take(180).collect();
            let depth = if e.depth >= 2 { 2 } else { 1 };
            Some((id, xml_escape(&truncated), depth))
        })
        .collect();

    if valid.is_empty() {
        return String::new();
    }

    let mut out = String::from("\n        <ol>");
    let mut i = 0;
    while i < valid.len() {
        let (ref id, ref label, depth) = valid[i];
        if depth == 1 {
            out.push_str(&format!(
                "\n          <li><a href=\"text/article.xhtml#{id}\">{label}</a>"
            ));
            let mut has_children = false;
            let mut j = i + 1;
            while j < valid.len() && valid[j].2 == 2 {
                if !has_children {
                    out.push_str("\n            <ol>");
                    has_children = true;
                }
                let (ref cid, ref clabel, _) = valid[j];
                out.push_str(&format!(
                    "\n              <li><a href=\"text/article.xhtml#{cid}\">{clabel}</a></li>"
                ));
                j += 1;
            }
            if has_children {
                out.push_str("\n            </ol>\n          ");
            }
            out.push_str("</li>");
            i = j;
        } else {
            out.push_str(&format!(
                "\n          <li><a href=\"text/article.xhtml#{id}\">{label}</a></li>"
            ));
            i += 1;
        }
    }
    out.push_str("\n        </ol>\n      ");
    out
}

pub struct EmbeddedRasterImage {
    pub zip_rel_path: String, // e.g. "images/img_000.jpg" or "images/cover.jpg"
    pub manifest_id: String,
    pub mime: &'static str,
    pub is_cover: bool,
    pub bytes: Vec<u8>,
}

pub struct ArticleEpubBuildParams<'a> {
    pub item_id: &'a str,
    pub title: &'a str,
    pub author: &'a str,
    pub site_name: Option<&'a str>,
    pub source_url: Option<&'a str>,
    pub published_at: Option<&'a str>,
    pub language: &'a str,
    pub reading_minutes: Option<i64>,
    pub final_body_xhtml: &'a str,
    pub toc_entries: &'a [WebArticleTocEntry],
    pub images: &'a [EmbeddedRasterImage],
}

/// Streams a valid, self-contained EPUB 3 archive forward-only into any `Write` sink
/// using the exact structure expected by `crate::services::epub`.
fn write_article_epub<W: Write>(
    sink: W,
    params: &ArticleEpubBuildParams<'_>,
) -> Result<W, AppError> {
    let mut writer = ZipWriter::new_stream(sink);
    let stored_opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let deflated_opts =
        SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    // 1. mimetype MUST be first and stored uncompressed per EPUB spec.
    writer
        .start_file("mimetype", stored_opts)
        .map_err(|_| AppError::io("Error generando cabecera EPUB."))?;
    writer
        .write_all(b"application/epub+zip")
        .map_err(|_| AppError::io("Error generando cabecera EPUB."))?;

    // 2. META-INF/container.xml
    let container_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"#;
    writer
        .start_file("META-INF/container.xml", deflated_opts)
        .map_err(|_| AppError::io("Error escribiendo container.xml del EPUB."))?;
    writer
        .write_all(container_xml.as_bytes())
        .map_err(|_| AppError::io("Error escribiendo container.xml del EPUB."))?;

    // 3. OEBPS/content.opf
    let escaped_id = xml_escape(params.item_id);
    let escaped_title = xml_escape(params.title);
    let escaped_author = xml_escape(params.author);
    let escaped_lang = xml_escape(params.language);
    let modified = format_epub_modified_utc();

    let mut manifest_items = String::from(
        "    <item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>\n    <item id=\"article\" href=\"text/article.xhtml\" media-type=\"application/xhtml+xml\"/>\n",
    );
    for img in params.images {
        let props = if img.is_cover {
            " properties=\"cover-image\""
        } else {
            ""
        };
        manifest_items.push_str(&format!(
            "    <item id=\"{}\" href=\"{}\" media-type=\"{}\"{props}/>\n",
            xml_escape(&img.manifest_id),
            xml_escape(&img.zip_rel_path),
            img.mime
        ));
    }

    let source_meta = match params.source_url {
        Some(url) if !url.is_empty() => {
            format!("    <dc:source>{}</dc:source>\n", xml_escape(url))
        }
        _ => String::new(),
    };
    let creator_meta = if !params.author.trim().is_empty() {
        format!("    <dc:creator>{escaped_author}</dc:creator>\n")
    } else {
        String::new()
    };
    let publisher_meta = match params.site_name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(site) => format!("    <dc:publisher>{}</dc:publisher>\n", xml_escape(site)),
        None => String::new(),
    };
    let date_meta = match params.published_at.map(str::trim).filter(|s| !s.is_empty()) {
        Some(dt) => format!("    <dc:date>{}</dc:date>\n", xml_escape(dt)),
        None => String::new(),
    };

    let opf_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:{escaped_id}</dc:identifier>
    <dc:title>{escaped_title}</dc:title>
{creator_meta}{publisher_meta}{date_meta}{source_meta}    <dc:language>{escaped_lang}</dc:language>
    <meta property="dcterms:modified">{modified}</meta>
  </metadata>
  <manifest>
{manifest_items}  </manifest>
  <spine>
    <itemref idref="article"/>
  </spine>
</package>
"#
    );
    writer
        .start_file("OEBPS/content.opf", deflated_opts)
        .map_err(|_| AppError::io("Error escribiendo content.opf del EPUB."))?;
    writer
        .write_all(opf_xml.as_bytes())
        .map_err(|_| AppError::io("Error escribiendo content.opf del EPUB."))?;

    // 4. OEBPS/nav.xhtml
    let nested_toc = build_nested_toc_ol(params.toc_entries);
    let nav_xhtml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="{escaped_lang}">
  <head>
    <meta charset="utf-8"/>
    <title>{escaped_title}</title>
  </head>
  <body>
    <nav epub:type="toc" id="toc">
      <h1>Contenido</h1>
      <ol>
        <li><a href="text/article.xhtml">{escaped_title}</a>{nested_toc}</li>
      </ol>
    </nav>
  </body>
</html>
"#
    );
    writer
        .start_file("OEBPS/nav.xhtml", deflated_opts)
        .map_err(|_| AppError::io("Error escribiendo índice nav.xhtml del EPUB."))?;
    writer
        .write_all(nav_xhtml.as_bytes())
        .map_err(|_| AppError::io("Error escribiendo índice nav.xhtml del EPUB."))?;

    // 5. OEBPS/text/article.xhtml
    let mut meta_parts: Vec<String> = Vec::new();
    let author_clean = params.author.trim();
    let site_clean = params.site_name.map(str::trim).unwrap_or("");
    if !author_clean.is_empty() {
        meta_parts.push(xml_escape(author_clean));
    }
    if !site_clean.is_empty() && !site_clean.eq_ignore_ascii_case(author_clean) {
        meta_parts.push(xml_escape(site_clean));
    }
    if let Some(published) = params.published_at.map(str::trim).filter(|s| !s.is_empty()) {
        meta_parts.push(xml_escape(published));
    }
    if let Some(mins) = params.reading_minutes.filter(|&m| m > 0) {
        meta_parts.push(format!("{mins} min de lectura"));
    }

    let meta_html = if !meta_parts.is_empty() {
        format!(
            "      <p class=\"article-meta\">{}</p>\n",
            meta_parts.join(" · ")
        )
    } else {
        String::new()
    };
    let source_html = match params.source_url {
        Some(url) if !url.is_empty() => {
            let escaped_url = xml_escape(url);
            format!(
                "      <p class=\"article-source\"><a href=\"{escaped_url}\">Leer artículo original</a></p>\n"
            )
        }
        _ => String::new(),
    };

    let article_xhtml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="{escaped_lang}">
  <head>
    <meta charset="utf-8"/>
    <title>{escaped_title}</title>
  </head>
  <body>
    <article>
      <header class="article-header">
        <h1>{escaped_title}</h1>
{meta_html}{source_html}      </header>
      <hr/>
      <section class="article-body">
{}
      </section>
    </article>
  </body>
</html>
"#,
        params.final_body_xhtml
    );
    writer
        .start_file("OEBPS/text/article.xhtml", deflated_opts)
        .map_err(|_| AppError::io("Error escribiendo contenido HTML del EPUB."))?;
    writer
        .write_all(article_xhtml.as_bytes())
        .map_err(|_| AppError::io("Error escribiendo contenido HTML del EPUB."))?;

    // 6. Embedded raster images (already compressed formats: store directly)
    for img in params.images {
        let full_zip_path = format!("OEBPS/{}", img.zip_rel_path);
        writer
            .start_file(&full_zip_path, stored_opts)
            .map_err(|_| AppError::io("Error empaquetando imagen en el EPUB."))?;
        writer
            .write_all(&img.bytes)
            .map_err(|_| AppError::io("Error empaquetando imagen en el EPUB."))?;
    }

    let stream_writer = writer
        .finish()
        .map_err(|_| AppError::io("Error finalizando archivo EPUB."))?;
    Ok(stream_writer.into_inner())
}

fn stream_article_epub_to_file(
    temp_path: &std::path::Path,
    params: &ArticleEpubBuildParams<'_>,
) -> Result<(String, u64), AppError> {
    let temp_file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temp_path)
        .map_err(|_| AppError::io("No se pudo crear el archivo EPUB temporal."))?;
    let buffered = BufWriter::with_capacity(64 * 1024, temp_file);
    let hashing = HashingWriter::new(buffered);
    let finished_hashing = write_article_epub(hashing, params)?;
    let (buf_writer, file_hash, file_size) = finished_hashing.finish();
    let file = buf_writer
        .into_inner()
        .map_err(|_| AppError::io("No se pudo vaciar el búfer del archivo EPUB."))?;
    file.sync_all()
        .map_err(|_| AppError::io("No se pudo sincronizar el archivo EPUB en disco."))?;
    Ok((file_hash, file_size))
}

/// Builds a valid, self-contained EPUB 3 archive in memory using the exact structure
/// expected by `crate::services::epub`.
#[cfg(test)]
pub fn build_article_epub_bytes(params: &ArticleEpubBuildParams<'_>) -> Result<Vec<u8>, AppError> {
    let cursor = write_article_epub(std::io::Cursor::new(Vec::new()), params)?;
    Ok(cursor.into_inner())
}

pub async fn fetch_web_article_html_service(raw_url: String) -> Result<FetchedWebPage, AppError> {
    let requested_url = validate_web_fetch_url(&raw_url)
        .map_err(AppError::validation)?
        .to_string();
    let client = get_ssrf_safe_client()?;
    let fetched = fetch_bytes_with_redirects(
        client,
        &requested_url,
        MAX_HTML_BYTES,
        MAX_HTML_FETCH_TIMEOUT,
        "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        true,
    )
    .await?;

    let byte_length = fetched.bytes.len() as u64;
    let html = decode_html_bytes(&fetched.bytes, &fetched.content_type);
    Ok(FetchedWebPage {
        requested_url,
        final_url: fetched.final_url.to_string(),
        status_code: fetched.status_code,
        content_type: fetched.content_type,
        html,
        byte_length,
    })
}

pub async fn fetch_web_image_preview_service(raw_url: String) -> Result<Vec<u8>, AppError> {
    let client = get_ssrf_safe_client()?;
    let fetched = fetch_bytes_with_redirects(
        client,
        &raw_url,
        MAX_SINGLE_IMAGE_BYTES,
        MAX_IMAGE_FETCH_TIMEOUT,
        "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8",
        false,
    )
    .await?;

    if detect_raster_mime_from_bytes(&fetched.bytes).is_none() {
        return Err(AppError::validation(
            "El enlace de imagen no devolvió una imagen rasterizada válida.",
        ));
    }

    Ok(fetched.bytes)
}

async fn download_single_image(client: &Client, raw_url: &str) -> Option<(Vec<u8>, &'static str)> {
    let fetched = fetch_bytes_with_redirects(
        client,
        raw_url,
        MAX_SINGLE_IMAGE_BYTES,
        MAX_IMAGE_FETCH_TIMEOUT,
        "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8",
        false,
    )
    .await
    .ok()?;
    let mime = detect_raster_mime_from_bytes(&fetched.bytes)?;
    Some((fetched.bytes, mime))
}

pub async fn save_web_article_epub_service(
    app: tauri::AppHandle,
    input: SaveWebArticleEpubInput,
) -> Result<SavedWebArticleEpubReport, AppError> {
    validate_item_id(&input.item_id).map_err(AppError::validation)?;
    let title = truncate_clean_text(&input.title, 512);
    if title.is_empty() {
        return Err(AppError::validation(
            "El título del artículo no puede estar vacío.",
        ));
    }
    let author = truncate_clean_text(&input.author, 256);
    let site_name = input
        .site_name
        .map(|s| truncate_clean_text(&s, MAX_SITE_NAME_CHARS))
        .filter(|s| !s.is_empty());
    let published_at = input
        .published_at
        .map(|s| truncate_clean_text(&s, MAX_PUBLISHED_AT_CHARS))
        .filter(|s| !s.is_empty());
    if input.body_xhtml.trim().is_empty() {
        return Err(AppError::validation(
            "El contenido del artículo está vacío.",
        ));
    }
    if input.body_xhtml.len() > MAX_BODY_XHTML_BYTES {
        return Err(AppError::validation(
            "El contenido del artículo supera el límite máximo permitido (4 MB).",
        ));
    }
    let normalized_source_url = match input.source_url {
        Some(ref raw) if !raw.trim().is_empty() => {
            Some(normalize_article_source_url(raw).map_err(AppError::validation)?)
        }
        _ => None,
    };
    let language = sanitize_lang_code(input.language.as_deref());

    // Build deduplicated download list for body images (max MAX_EMBEDDED_IMAGES) + optional cover.
    let body_image_urls: Vec<String> = input
        .image_urls
        .into_iter()
        .take(MAX_EMBEDDED_IMAGES)
        .collect();
    let cover_url_opt = input
        .cover_image_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut unique_urls: Vec<String> = Vec::new();
    for url in &body_image_urls {
        if !url.trim().is_empty() && !unique_urls.contains(url) {
            unique_urls.push(url.clone());
        }
    }
    if let Some(ref cover_url) = cover_url_opt {
        if !unique_urls.contains(cover_url) {
            unique_urls.push(cover_url.clone());
        }
    }

    let mut downloaded: HashMap<String, (Vec<u8>, &'static str)> = HashMap::new();
    let mut failed_images: u32 = 0;

    if !unique_urls.is_empty() {
        if let Ok(client) = get_ssrf_safe_client() {
            let total_unique = unique_urls.len();
            let mut fetch_stream = stream::iter(unique_urls.into_iter().map(|url| async move {
                let res = download_single_image(client, &url).await;
                (url, res)
            }))
            .buffer_unordered(IMAGE_FETCH_CONCURRENCY);

            let mut total_bytes: usize = 0;
            let mut processed: usize = 0;
            while let Some((url, res)) = fetch_stream.next().await {
                processed += 1;
                if let Some((bytes, mime)) = res {
                    if total_bytes.saturating_add(bytes.len()) <= MAX_TOTAL_IMAGES_BYTES {
                        total_bytes += bytes.len();
                        downloaded.insert(url, (bytes, mime));
                        if total_bytes >= MAX_TOTAL_IMAGES_BYTES {
                            failed_images = failed_images
                                .saturating_add(total_unique.saturating_sub(processed) as u32);
                            break;
                        }
                    } else {
                        failed_images += 1;
                    }
                } else {
                    failed_images += 1;
                }
            }
        } else {
            failed_images = unique_urls.len() as u32;
        }
    }

    let mut embedded: Vec<EmbeddedRasterImage> = Vec::new();
    let mut embedded_images_count: u32 = 0;
    let mut body_zip_by_url: HashMap<String, String> = HashMap::new();
    let mut valid_image_map: HashMap<String, String> = HashMap::new();

    for (idx, url) in body_image_urls.iter().enumerate() {
        let placeholder = format!("__LIBRORY_IMG_{idx}__");
        if let Some(existing_zip) = body_zip_by_url.get(url) {
            valid_image_map.insert(placeholder, format!("../{existing_zip}"));
            continue;
        }
        if let Some((bytes, mime)) = downloaded.remove(url) {
            if let Some(ext) = raster_extension_for_mime(mime) {
                let rel_path = format!("images/img_{idx:03}.{ext}");
                valid_image_map.insert(placeholder, format!("../{rel_path}"));
                body_zip_by_url.insert(url.clone(), rel_path.clone());
                embedded.push(EmbeddedRasterImage {
                    zip_rel_path: rel_path,
                    manifest_id: format!("img-{idx:03}"),
                    mime,
                    is_cover: false,
                    bytes,
                });
                embedded_images_count += 1;
            }
        }
    }

    let final_body_xhtml = sanitize_article_body_xhtml(&input.body_xhtml, &valid_image_map)?;
    if final_body_xhtml.is_empty() {
        return Err(AppError::validation(
            "El contenido del artículo quedó vacío tras la sanitización.",
        ));
    }

    // Mark cover image (if available) with `properties="cover-image"`.
    let mut has_cover = false;
    if let Some(ref cover_url) = cover_url_opt {
        if let Some(existing_idx) = embedded.iter().position(|img| {
            body_zip_by_url
                .get(cover_url)
                .is_some_and(|p| p == &img.zip_rel_path)
        }) {
            embedded[existing_idx].is_cover = true;
            has_cover = true;
        } else if let Some((bytes, mime)) = downloaded.remove(cover_url) {
            if let Some(ext) = raster_extension_for_mime(mime) {
                embedded.push(EmbeddedRasterImage {
                    zip_rel_path: format!("images/cover.{ext}"),
                    manifest_id: "cover-image".to_string(),
                    mime,
                    is_cover: true,
                    bytes,
                });
                has_cover = true;
            }
        }
    }

    let item_id = input.item_id;
    let reading_minutes = input.reading_minutes;
    let toc_entries = input.toc_entries;

    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| AppError::io("No se pudo resolver el directorio local."))?;
        let books_dir = app_data.join("books");
        fs::create_dir_all(&books_dir)
            .map_err(|_| AppError::io("No se pudo crear la carpeta local de libros."))?;
        restrict_dir_permissions(&books_dir);

        let target_filename = format!("{item_id}.epub");
        let target_path = books_dir.join(&target_filename);
        if target_path.exists() {
            return Err(AppError::validation(
                "Ya existe un recurso con el mismo identificador.",
            ));
        }
        ensure_not_symlink(&target_path).map_err(AppError::validation)?;

        let temp_path = books_dir.join(format!(".article_{item_id}_{}.epub", uuid::Uuid::new_v4()));
        let params = ArticleEpubBuildParams {
            item_id: &item_id,
            title: &title,
            author: &author,
            site_name: site_name.as_deref(),
            source_url: normalized_source_url.as_deref(),
            published_at: published_at.as_deref(),
            language: &language,
            reading_minutes,
            final_body_xhtml: &final_body_xhtml,
            toc_entries: &toc_entries,
            images: &embedded,
        };
        let (file_hash, file_size) = match stream_article_epub_to_file(&temp_path, &params) {
            Ok(meta) => meta,
            Err(err) => {
                let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                return Err(err);
            }
        };
        restrict_file_permissions(&temp_path);

        let publish_res = match fs::hard_link(&temp_path, &target_path) {
            Ok(()) => {
                let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                Ok(())
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                Err(AppError::validation(
                    "Ya existe un recurso con el mismo identificador.",
                ))
            }
            Err(_) => {
                if let Err(e) = ensure_not_symlink(&target_path) {
                    let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                    Err(AppError::validation(e))
                } else if target_path.exists() {
                    let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                    Err(AppError::validation(
                        "Ya existe un recurso con el mismo identificador.",
                    ))
                } else if retry_fs_op(|| fs::rename(&temp_path, &target_path)).is_err() {
                    let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                    Err(AppError::io("No se pudo finalizar el archivo EPUB."))
                } else {
                    Ok(())
                }
            }
        };
        publish_res?;

        Ok(SavedWebArticleEpubReport {
            item_id,
            file_path: format!("books/{target_filename}"),
            file_size,
            file_hash,
            embedded_images: embedded_images_count,
            failed_images,
            has_cover,
        })
    })
    .await
    .map_err(|_| AppError::internal("Error interno generando el archivo EPUB del artículo."))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::epub::{
        extract_epub_index_sections, extract_epub_metadata, open_epub_book, read_epub_chapter,
        read_epub_cover_image, read_epub_raster_asset,
    };
    use std::path::PathBuf;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "librory_web_article_test_{}_{}",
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

    #[test]
    fn strip_failed_image_placeholder_handles_self_closing_and_attributes() {
        let input = r#"<p>Antes</p><figure><img alt="Foto" src="__LIBRORY_IMG_1__" /><figcaption>Pie</figcaption></figure><img src="__LIBRORY_IMG_2__"><p>Ok <img src="../images/img_000.png" alt="ok"/></p>"#;
        let step1 = strip_failed_image_placeholder(input, "__LIBRORY_IMG_1__");
        assert!(!step1.contains("__LIBRORY_IMG_1__"));
        assert!(step1.contains("<figcaption>Pie</figcaption>"));
        let step2 = strip_failed_image_placeholder(&step1, "__LIBRORY_IMG_2__");
        assert!(!step2.contains("__LIBRORY_IMG_2__"));
        assert!(step2.contains(r#"<img src="../images/img_000.png" alt="ok"/>"#));
    }

    #[test]
    fn generated_epub_roundtrips_through_librory_epub_reader_and_fts_indexer() {
        let dir = TempDirGuard::new("roundtrip");
        let books_dir = dir.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();

        let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde";
        let images = vec![EmbeddedRasterImage {
            zip_rel_path: "images/img_000.png".to_string(),
            manifest_id: "img-000".to_string(),
            mime: "image/png",
            is_cover: true,
            bytes: png_bytes.to_vec(),
        }];
        let toc = vec![
            WebArticleTocEntry {
                id: "sec-1".to_string(),
                label: "Introducción & Contexto".to_string(),
                depth: 1,
            },
            WebArticleTocEntry {
                id: "sec-2".to_string(),
                label: "Detalles técnicos".to_string(),
                depth: 2,
            },
        ];
        let body = r#"<p>Primer párrafo sobre lectura offline.</p><h2 data-epub-id="sec-1" id="sec-1">Introducción &amp; Contexto</h2><p><img src="../images/img_000.png" alt="Diagrama"/></p><h3 data-epub-id="sec-2" id="sec-2">Detalles técnicos</h3><p>Contenido indexable en FTS5.</p>"#;

        let epub_bytes = build_article_epub_bytes(&ArticleEpubBuildParams {
            item_id: "art-roundtrip-1",
            title: "Arquitectura Local & Offline <EPUB>",
            author: "Ada Lovelace",
            site_name: Some("Blog Técnico"),
            source_url: Some("https://example.org/post?a=1&b=2"),
            published_at: Some("2026-12-20"),
            language: "es",
            reading_minutes: Some(4),
            final_body_xhtml: body,
            toc_entries: &toc,
            images: &images,
        })
        .unwrap();

        let epub_path = books_dir.join("art-roundtrip-1.epub");
        fs::write(&epub_path, &epub_bytes).unwrap();

        let meta = extract_epub_metadata(&books_dir, "books/art-roundtrip-1.epub").unwrap();
        assert_eq!(
            meta.title.as_deref(),
            Some("Arquitectura Local & Offline <EPUB>")
        );
        assert_eq!(meta.author.as_deref(), Some("Ada Lovelace"));
        assert_eq!(meta.page_count, 1);
        assert!(meta.has_cover);
        assert_eq!(meta.cover_mime_type.as_deref(), Some("image/png"));

        let (cover_bytes, cover_mime) =
            read_epub_cover_image(&books_dir, "books/art-roundtrip-1.epub")
                .unwrap()
                .unwrap();
        assert_eq!(cover_bytes, png_bytes);
        assert_eq!(cover_mime, "image/png");

        let manifest = open_epub_book(&books_dir, "books/art-roundtrip-1.epub").unwrap();
        assert_eq!(manifest.chapter_count, 1);
        assert_eq!(manifest.toc.len(), 3);
        assert_eq!(manifest.toc[0].depth, 0);
        assert_eq!(manifest.toc[1].label, "Introducción & Contexto");
        assert_eq!(manifest.toc[1].anchor_id.as_deref(), Some("sec-1"));
        assert_eq!(manifest.toc[1].depth, 1);
        assert_eq!(manifest.toc[2].label, "Detalles técnicos");
        assert_eq!(manifest.toc[2].anchor_id.as_deref(), Some("sec-2"));
        assert_eq!(manifest.toc[2].depth, 2);

        let chapter = read_epub_chapter(&books_dir, "books/art-roundtrip-1.epub", 0).unwrap();
        assert!(chapter
            .raw_markup
            .contains("https://example.org/post?a=1&amp;b=2"));
        assert!(chapter.raw_markup.contains("4 min de lectura"));
        assert!(chapter.raw_markup.contains("../images/img_000.png"));

        let (asset_bytes, asset_mime) =
            read_epub_raster_asset(&epub_path, "OEBPS/images/img_000.png").unwrap();
        assert_eq!(asset_bytes, png_bytes);
        assert_eq!(asset_mime, "image/png");

        let sections =
            extract_epub_index_sections(&books_dir, "books/art-roundtrip-1.epub").unwrap();
        assert_eq!(sections.len(), 1);
        assert_eq!(sections[0].page_number, 1);
        assert!(sections[0].content.contains("lectura offline"));
        assert!(sections[0].content.contains("Contenido indexable en FTS5"));
        crate::services::epub::evict_cached_book(&epub_path);
    }

    #[test]
    fn streaming_epub_writer_matches_sha256_and_shares_singleton_client() {
        let dir = TempDirGuard::new("stream_hash");
        let books_dir = dir.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let epub_path = books_dir.join("stream-1.epub");

        let c1 = get_ssrf_safe_client().unwrap();
        let c2 = get_ssrf_safe_client().unwrap();
        assert!(std::ptr::eq(c1, c2));

        let params = ArticleEpubBuildParams {
            item_id: "stream-1",
            title: "Streaming EPUB Test",
            author: "Tester",
            site_name: Some("Blog"),
            source_url: Some("https://example.org/stream"),
            published_at: Some("2026-12-27"),
            language: "es",
            reading_minutes: Some(2),
            final_body_xhtml: "<p>Streamed directly to disk.</p>",
            toc_entries: &[],
            images: &[],
        };
        let (stream_sha, stream_size) = stream_article_epub_to_file(&epub_path, &params).unwrap();
        let disk_bytes = fs::read(&epub_path).unwrap();
        assert_eq!(stream_size, disk_bytes.len() as u64);
        assert_eq!(stream_sha, hex::encode(Sha256::digest(&disk_bytes)));

        let manifest = open_epub_book(&books_dir, "books/stream-1.epub").unwrap();
        assert_eq!(manifest.title, "Streaming EPUB Test");
        let ch = read_epub_chapter(&books_dir, "books/stream-1.epub", 0).unwrap();
        assert!(ch.raw_markup.contains("Streamed directly to disk."));
        crate::services::epub::evict_cached_book(&epub_path);
    }

    #[test]
    fn ts_rs_web_article_dtos_compile() {
        use ts_rs::{Config, TS};
        let cfg = Config::default().with_large_int("number");
        assert!(FetchedWebPage::decl(&cfg).contains("finalUrl"));
        assert!(SaveWebArticleEpubInput::decl(&cfg).contains("bodyXhtml"));
        assert!(SavedWebArticleEpubReport::decl(&cfg).contains("embeddedImages"));
    }

    #[test]
    fn fetch_hardening_helpers_block_downgrades_nonstandard_ports_and_bad_content_types() {
        let https_url = Url::parse("https://example.org/a").unwrap();
        let http_url = Url::parse("http://example.org/b").unwrap();
        let https_next = Url::parse("https://cdn.example.org/b").unwrap();
        assert!(ensure_no_scheme_downgrade(&https_url, &http_url).is_err());
        assert!(ensure_no_scheme_downgrade(&https_url, &https_next).is_ok());
        assert!(ensure_no_scheme_downgrade(&http_url, &https_next).is_ok());

        assert!(ensure_standard_web_port(&Url::parse("https://example.org/").unwrap()).is_ok());
        assert!(ensure_standard_web_port(&Url::parse("http://example.org:80/").unwrap()).is_ok());
        assert!(ensure_standard_web_port(&Url::parse("https://example.org:443/").unwrap()).is_ok());
        assert!(
            ensure_standard_web_port(&Url::parse("http://example.org:8080/").unwrap()).is_err()
        );
        assert!(ensure_standard_web_port(&Url::parse("https://example.org:22/").unwrap()).is_err());

        assert!(is_allowed_html_media_type(&content_type_essence("")));
        assert!(is_allowed_html_media_type(&content_type_essence(
            "TEXT/HTML; charset=utf-8"
        )));
        assert!(is_allowed_html_media_type(&content_type_essence(
            "application/xhtml+xml; charset=UTF-8"
        )));
        assert!(is_allowed_html_media_type(&content_type_essence(
            "application/xml"
        )));
        assert!(!is_allowed_html_media_type(&content_type_essence(
            "application/json; profile=\"text/html\""
        )));
        assert!(!is_allowed_html_media_type(&content_type_essence(
            "text/plain"
        )));
        assert!(!is_allowed_html_media_type(&content_type_essence(
            "image/svg+xml"
        )));
    }

    #[test]
    fn xml_escape_strips_noncharacters_and_control_bytes() {
        let raw = "A\0B\x07C\u{FFFE}D\u{FFFF}E\n\t\r<>&\"'";
        assert_eq!(xml_escape(raw), "ABCDE\n\t\r&lt;&gt;&amp;&quot;&#39;");
    }

    #[test]
    fn strip_failed_image_placeholder_handles_gt_inside_quoted_alt() {
        let input = r#"<p>Inicio</p><img alt="a > b" src="__LIBRORY_IMG_1__" /><p>Fin</p>"#;
        let out = strip_failed_image_placeholder(input, "__LIBRORY_IMG_1__");
        assert_eq!(out, "<p>Inicio</p><p>Fin</p>");
    }

    #[test]
    fn rust_xhtml_sanitizer_drops_dangerous_subtrees_attrs_dtd_and_failed_images() {
        let mut image_map = HashMap::new();
        image_map.insert(
            "__LIBRORY_IMG_0__".to_string(),
            "../images/img_000.png".to_string(),
        );

        let raw = concat!(
            r#"<?xml version="1.0"?>"#,
            r#"<!DOCTYPE html [<!ENTITY xxe "boom">]>"#,
            r#"<!-- secret comment -->"#,
            r#"<div onclick="evil()" style="color:red" data-x="1" id="sec-1">"#,
            r#"<script>alert(1)</script>"#,
            r#"<style>body{display:none}</style>"#,
            r#"<svg><circle cx="10"/></svg>"#,
            r#"<math><mi>x</mi></math>"#,
            r#"<iframe src="https://evil.example">fallback</iframe>"#,
            r#"<form><input name="p"/><button>Go</button></form>"#,
            r#"<p lang="es" dir="ltr">Hola <![CDATA[<seguro>]]> &amp; &#233;.</p>"#,
            r#"<p><a href="https://example.org/ok" onclick="x()" title="Ref">Ok</a> "#,
            r#"<a href="javascript:alert(1)">JS</a> "#,
            r#"<a href="&#106;avascript:alert(2)">EntityJS</a> "#,
            r#"<a href="http://127.0.0.1/secret">Local</a> "#,
            r##"<a href="#sec-1">Frag</a></p>"##,
            r#"<img src="__LIBRORY_IMG_0__" alt="Diag" width="320" height="240" onerror="x()"/>"#,
            r#"<img alt="a > b" src="__LIBRORY_IMG_1__" />"#,
            r#"<img src="https://evil.example/track.png" alt="remote"/>"#,
            r#"<table><tr><th colspan="2" rowspan="999">H</th></tr><tr><td><![CDATA[v]]></td></tr></table>"#,
            r#"<ol start="3"><li><time datetime="2026-12-27">hoy</time></li></ol>"#,
            r#"<customtag>Conservado</customtag>"#,
            r#"<p id="1bad">mal id</p>"#,
            r#"</div>"#,
        );

        let clean = sanitize_article_body_xhtml(raw, &image_map).unwrap();
        assert!(!clean.contains("DOCTYPE"));
        assert!(!clean.contains("ENTITY"));
        assert!(!clean.contains("secret comment"));
        assert!(!clean.contains("<?xml"));
        assert!(!clean.contains("<script"));
        assert!(!clean.contains("alert(1)"));
        assert!(!clean.contains("<style"));
        assert!(!clean.contains("<svg"));
        assert!(!clean.contains("<math"));
        assert!(!clean.contains("<iframe"));
        assert!(!clean.contains("fallback"));
        assert!(!clean.contains("<form"));
        assert!(!clean.contains("onclick"));
        assert!(!clean.contains("onerror"));
        assert!(!clean.contains("style="));
        assert!(!clean.contains("data-x"));
        assert!(!clean.contains("javascript:"));
        assert!(!clean.contains("127.0.0.1"));
        assert!(!clean.contains("evil.example"));
        assert!(!clean.contains("__LIBRORY_IMG_1__"));
        assert!(!clean.contains("a &gt; b"));
        assert!(!clean.contains("rowspan=\"999\""));
        assert!(!clean.contains("customtag"));
        assert!(!clean.contains("id=\"1bad\""));
        assert!(!clean.contains("<![CDATA["));

        assert!(clean.contains(r#"<div id="sec-1">"#));
        assert!(clean.contains(r#"<p lang="es" dir="ltr">Hola &lt;seguro&gt; &amp; é.</p>"#));
        assert!(clean.contains(r#"<a href="https://example.org/ok" title="Ref">Ok</a>"#));
        assert!(clean.contains("Ok</a> JS EntityJS Local <a href=\"#sec-1\">Frag</a>"));
        assert!(clean.contains(r##"<a href="#sec-1">Frag</a>"##));
        assert!(clean
            .contains(r#"<img src="../images/img_000.png" alt="Diag" width="320" height="240"/>"#));
        assert!(clean.contains(r#"<th colspan="2">H</th>"#));
        assert!(
            clean.contains(r#"<ol start="3"><li><time datetime="2026-12-27">hoy</time></li></ol>"#)
        );
        assert!(clean.contains("Conservado"));
        assert!(clean.contains("<p>mal id</p>"));

        // Duplicate href/src must either fail strict XML parsing or be unwrapped/dropped.
        let dup_href =
            r#"<p><a href="https://example.org/a" href="javascript:alert(3)">Dup</a></p>"#;
        if let Ok(dup_clean) = sanitize_article_body_xhtml(dup_href, &image_map) {
            assert!(!dup_clean.contains("javascript:"));
            assert!(!dup_clean.contains("<a"));
        }
        let dup_src = r#"<img src="__LIBRORY_IMG_0__" src="__LIBRORY_IMG_1__" alt="dup"/>"#;
        if let Ok(dup_img_clean) = sanitize_article_body_xhtml(dup_src, &image_map) {
            assert!(!dup_img_clean.contains("<img"));
        }

        // Verify sanitized output re-parses cleanly with strict quick-xml check_end_names=true.
        let mut check = Reader::from_str(&clean);
        check.config_mut().check_end_names = true;
        while !matches!(check.read_event().unwrap(), Event::Eof) {}
    }

    #[test]
    fn rust_xhtml_sanitizer_rejects_malformed_xml_and_excessive_nesting() {
        let image_map = HashMap::new();
        assert!(sanitize_article_body_xhtml("<p><div></p></div>", &image_map).is_err());

        let deep = format!("{}{}", "<div>".repeat(70), "</div>".repeat(70));
        assert!(sanitize_article_body_xhtml(&deep, &image_map).is_err());

        // Namespace-prefixed elements must never be emitted.
        let prefixed =
            r#"<p><evil:script>bad()</evil:script><x:a href="https://example.org">ok</x:a></p>"#;
        let clean = sanitize_article_body_xhtml(prefixed, &image_map).unwrap();
        assert!(!clean.contains("bad()"));
        assert!(!clean.contains("evil:"));
        assert!(!clean.contains("x:a"));
        assert!(clean.contains("ok"));
    }

    #[test]
    fn decode_html_bytes_honors_meta_charset_and_windows_1252_fallback() {
        let html_meta =
            b"<html><head><meta charset=\"windows-1252\"></head><body>Espa\xf1a \x93caf\xe9\x94</body></html>";
        let decoded = decode_html_bytes(html_meta, "text/html");
        assert!(decoded.contains("España \u{201C}café\u{201D}"));
        assert!(!decoded.contains('\u{FFFD}'));

        let html_no_meta = b"<p>Epistemolog\xeda en Espa\xf1a</p>";
        let fallback = decode_html_bytes(html_no_meta, "text/html");
        assert_eq!(fallback, "<p>Epistemología en España</p>");

        let html_bom = b"\xEF\xBB\xBF<p>Hola \xc3\xa1</p>";
        assert_eq!(decode_html_bytes(html_bom, "text/html"), "<p>Hola á</p>");

        let mut image_map = HashMap::new();
        let _ = &mut image_map;
        let entities = sanitize_article_body_xhtml(
            "<p>Espa&ntilde;a &amp; &iquest;caf&eacute;?</p>",
            &image_map,
        )
        .unwrap();
        assert!(entities.contains("España &amp; ¿café?"));
    }
}
