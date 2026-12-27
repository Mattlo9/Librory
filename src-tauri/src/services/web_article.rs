use crate::error::AppError;
use crate::services::epub::detect_raster_mime_from_bytes;
use crate::services::storage::{restrict_dir_permissions, restrict_file_permissions, retry_fs_op};
use crate::time;
use crate::validation::{
    ensure_not_symlink, is_forbidden_ssrf_ip, normalize_article_source_url, validate_item_id,
    validate_web_fetch_url,
};
use futures_util::stream::{self, StreamExt};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{ACCEPT, CONTENT_TYPE, LOCATION};
use reqwest::redirect::Policy;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{BufWriter, Write};
use std::net::SocketAddr;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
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
const USER_AGENT: &str =
    "Mozilla/5.0 (compatible; Librory/0.12; +https://github.com/Mattlo9/Librory)";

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

async fn fetch_bytes_with_redirects(
    client: &Client,
    initial_url: &str,
    max_bytes: usize,
    timeout: Duration,
    accept_header: &str,
    expect_html: bool,
) -> Result<FetchedBytes, AppError> {
    let mut current_url = validate_web_fetch_url(initial_url).map_err(AppError::validation)?;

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
        let response = client
            .get(current_url.clone())
            .timeout(timeout)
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
            current_url =
                validate_web_fetch_url(next_url.as_str()).map_err(AppError::validation)?;
            continue;
        }

        let content_type = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .trim()
            .to_string();
        let ct_lower = content_type.to_ascii_lowercase();

        if expect_html {
            if ct_lower.contains("application/pdf") || url_path_has_extension(&current_url, ".pdf")
            {
                return Err(AppError::validation(
                    "Esta URL apunta a un archivo PDF directo. Descárgalo en tu equipo e impórtalo con «Importar PDF / EPUB».",
                ));
            }
            if ct_lower.contains("application/epub+zip")
                || url_path_has_extension(&current_url, ".epub")
            {
                return Err(AppError::validation(
                    "Esta URL apunta a un archivo EPUB directo. Descárgalo en tu equipo e impórtalo con «Importar PDF / EPUB».",
                ));
            }
            if !status.is_success() {
                return Err(AppError::validation(status_error_message(status)));
            }
            if !ct_lower.is_empty()
                && !ct_lower.contains("text/html")
                && !ct_lower.contains("application/xhtml+xml")
                && !ct_lower.contains("text/plain")
            {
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
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|err| AppError::io(map_reqwest_error(&err)))?
        {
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

fn decode_html_bytes(bytes: &[u8], content_type: &str) -> String {
    let ct_lower = content_type.to_ascii_lowercase();
    let is_latin_declared = ct_lower.contains("iso-8859-1")
        || ct_lower.contains("latin1")
        || ct_lower.contains("windows-1252")
        || ct_lower.contains("cp1252");
    if is_latin_declared {
        return decode_windows_1252(bytes);
    }
    match std::str::from_utf8(bytes) {
        Ok(utf8) => utf8.to_string(),
        Err(_) => String::from_utf8_lossy(bytes).into_owned(),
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
            '\0' => {}
            c if c.is_control() && c != '\n' && c != '\r' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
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

/// Removes an `<img ...>` tag containing the given placeholder token in linear O(N) time.
fn strip_failed_image_placeholder(xhtml: &str, placeholder: &str) -> String {
    let mut out = String::with_capacity(xhtml.len());
    let mut rest = xhtml;

    while let Some(pos) = rest.find(placeholder) {
        let before = &rest[..pos];
        let after = &rest[pos + placeholder.len()..];
        let img_start = before.rfind("<img").or_else(|| before.rfind("<IMG"));
        if let Some(start) = img_start {
            // Ensure no tag boundary `>` appeared between `<img` and the placeholder.
            if !before[start..].contains('>') {
                if let Some(rel_end) = after.find('>') {
                    out.push_str(&before[..start]);
                    rest = &after[rel_end + 1..];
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
        Duration::from_secs(20),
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
        Duration::from_secs(12),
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
        Duration::from_secs(12),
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
    let title: String = input.title.trim().chars().take(512).collect();
    if title.is_empty() {
        return Err(AppError::validation(
            "El título del artículo no puede estar vacío.",
        ));
    }
    let author: String = input.author.trim().chars().take(256).collect();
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
            type DownloadedImageEntry = (String, Option<(Vec<u8>, &'static str)>);
            let results: Vec<DownloadedImageEntry> =
                stream::iter(unique_urls.into_iter().map(|url| async move {
                    let res = download_single_image(client, &url).await;
                    (url, res)
                }))
                .buffer_unordered(IMAGE_FETCH_CONCURRENCY)
                .collect()
                .await;

            let mut total_bytes: usize = 0;
            for (url, res) in results {
                if let Some((bytes, mime)) = res {
                    if total_bytes.saturating_add(bytes.len()) <= MAX_TOTAL_IMAGES_BYTES {
                        total_bytes += bytes.len();
                        downloaded.insert(url, (bytes, mime));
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
    let mut final_body_xhtml = input.body_xhtml;
    let mut embedded_images_count: u32 = 0;
    let mut body_zip_by_url: HashMap<String, String> = HashMap::new();

    for (idx, url) in body_image_urls.iter().enumerate() {
        let placeholder = format!("__LIBRORY_IMG_{idx}__");
        if let Some(existing_zip) = body_zip_by_url.get(url) {
            let from = format!("src=\"{placeholder}\"");
            let to = format!("src=\"../{existing_zip}\"");
            final_body_xhtml = final_body_xhtml.replace(&from, &to);
            continue;
        }
        if let Some((bytes, mime)) = downloaded.remove(url) {
            if let Some(ext) = raster_extension_for_mime(mime) {
                let rel_path = format!("images/img_{idx:03}.{ext}");
                let from = format!("src=\"{placeholder}\"");
                let to = format!("src=\"../{rel_path}\"");
                final_body_xhtml = final_body_xhtml.replace(&from, &to);
                body_zip_by_url.insert(url.clone(), rel_path.clone());
                embedded.push(EmbeddedRasterImage {
                    zip_rel_path: rel_path,
                    manifest_id: format!("img-{idx:03}"),
                    mime,
                    is_cover: false,
                    bytes,
                });
                embedded_images_count += 1;
                continue;
            }
        }
        final_body_xhtml = strip_failed_image_placeholder(&final_body_xhtml, &placeholder);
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
    let site_name = input.site_name;
    let published_at = input.published_at;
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
}
