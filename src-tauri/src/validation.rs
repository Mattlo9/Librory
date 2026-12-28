use std::fs;
use std::net::IpAddr;
use std::path::{Component, Path, PathBuf, Prefix};
use url::Url;

pub const MAX_ITEM_ID_LEN: usize = 80;
pub const MAX_FTS_QUERY_CHARS: usize = 256;
pub const MAX_FTS_TOKENS: usize = 12;
pub const MAX_NOTE_FOLDER_DEPTH: usize = 8;
pub const MAX_NOTE_FOLDER_SEGMENT_CHARS: usize = 80;

/// Checks whether a filename or directory stem matches a Windows reserved DOS device name.
pub fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim();
    if stem.is_empty() {
        return false;
    }
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
            | "CONIN$"
            | "CONOUT$"
            | "CLOCK$"
    )
}

pub fn validate_item_id(item_id: &str) -> Result<(), String> {
    if item_id.is_empty() || item_id.len() > MAX_ITEM_ID_LEN {
        return Err("Identificador de recurso inválido.".to_string());
    }
    if !item_id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
    {
        return Err("El identificador contiene caracteres no permitidos.".to_string());
    }
    if is_windows_reserved_name(item_id) {
        return Err("El identificador utiliza un nombre reservado del sistema.".to_string());
    }
    Ok(())
}

/// Validates a stored book relative path (`books/<safe_id>.(pdf|epub)`).
/// Returns `(item_id, extension)` when valid.
pub fn validate_book_relative_path(relative_path: &str) -> Result<(&str, &str), String> {
    if relative_path.contains('\0') || relative_path.contains('\\') || relative_path.contains("..")
    {
        return Err("Ruta de libro inválida.".to_string());
    }
    let Some(filename) = relative_path.strip_prefix("books/") else {
        return Err("La ruta del libro debe permanecer dentro de books/.".to_string());
    };
    if filename.contains('/') {
        return Err("La ruta del libro no puede contener subdirectorios.".to_string());
    }
    let Some((stem, ext)) = filename.rsplit_once('.') else {
        return Err("Extensión de libro inválida.".to_string());
    };
    if ext != "pdf" && ext != "epub" {
        return Err("Solo se admiten archivos locales PDF o EPUB.".to_string());
    }
    validate_item_id(stem)?;
    Ok((stem, ext))
}

/// Validates a stored cover relative path (`covers/<safe_id>.webp`).
pub fn validate_cover_relative_path(relative_path: &str) -> Result<&str, String> {
    if relative_path.contains('\0') || relative_path.contains('\\') || relative_path.contains("..")
    {
        return Err("Ruta de portada inválida.".to_string());
    }
    let Some(filename) = relative_path.strip_prefix("covers/") else {
        return Err("La ruta de portada debe permanecer dentro de covers/.".to_string());
    };
    if filename.contains('/') {
        return Err("La ruta de portada no puede contener subdirectorios.".to_string());
    }
    let Some(stem) = filename.strip_suffix(".webp") else {
        return Err("La portada debe tener formato .webp.".to_string());
    };
    validate_item_id(stem)?;
    Ok(stem)
}

/// Validates `items.file_path` persisted in SQLite (`books/<id>.(pdf|epub)` or `sample/<slug>.(pdf|epub)`).
pub fn validate_item_file_path(relative_path: &str) -> Result<(), String> {
    if validate_book_relative_path(relative_path).is_ok() {
        return Ok(());
    }
    if relative_path.contains('\0') || relative_path.contains('\\') || relative_path.contains("..")
    {
        return Err("Ruta de recurso inválida.".to_string());
    }
    let Some(filename) = relative_path.strip_prefix("sample/") else {
        return Err("La ruta del recurso debe pertenecer a books/ o sample/.".to_string());
    };
    if filename.contains('/') {
        return Err("La ruta de muestra no puede contener subdirectorios.".to_string());
    }
    let Some((stem, ext)) = filename.rsplit_once('.') else {
        return Err("Extensión de recurso inválida.".to_string());
    };
    if ext != "pdf" && ext != "epub" {
        return Err("Solo se admiten archivos PDF o EPUB.".to_string());
    }
    validate_item_id(stem)
}

/// Rejects UNC network shares, device namespaces, NUL bytes, DOS reserved names,
/// and NTFS Alternate Data Streams while allowing Windows `\\?\X:\...` verbatim disk paths.
pub fn reject_unsafe_os_path(path: &Path) -> Result<(), String> {
    let raw = path.to_string_lossy();
    if raw.is_empty() || raw.contains('\0') {
        return Err("La ruta proporcionada no es válida.".to_string());
    }

    let mut has_verbatim_disk_prefix = false;
    let mut components = path.components().peekable();
    while let Some(component) = components.next() {
        if let Component::Prefix(prefix_component) = component {
            match prefix_component.kind() {
                Prefix::Disk(_) => {
                    if !matches!(components.peek(), Some(Component::RootDir)) {
                        return Err(
                            "No se permiten rutas relativas a una unidad de disco.".to_string()
                        );
                    }
                }
                Prefix::VerbatimDisk(_) => {
                    has_verbatim_disk_prefix = true;
                    if !matches!(components.peek(), Some(Component::RootDir)) {
                        return Err(
                            "No se permiten rutas relativas a una unidad de disco.".to_string()
                        );
                    }
                }
                Prefix::UNC(_, _)
                | Prefix::VerbatimUNC(_, _)
                | Prefix::DeviceNS(_)
                | Prefix::Verbatim(_) => {
                    return Err("No se permiten rutas UNC ni espacios de dispositivo.".to_string());
                }
            }
        } else if let Component::Normal(segment) = component {
            let seg_str = segment.to_string_lossy();
            // Reject NTFS Alternate Data Streams (e.g., "note.txt:.md")
            if seg_str.contains(':') {
                return Err(
                    "La ruta contiene caracteres de flujo alternativo no permitidos.".to_string(),
                );
            }
            if is_windows_reserved_name(&seg_str) {
                return Err("La ruta contiene un nombre reservado del sistema.".to_string());
            }
        }
    }

    if !has_verbatim_disk_prefix && (raw.starts_with(r"\\") || raw.starts_with("//")) {
        return Err("No se permiten rutas de red UNC o de dispositivo.".to_string());
    }

    Ok(())
}

/// Formats a canonical path for OS openers and UI display, stripping Windows `\\?\C:\...`
/// verbatim disk prefixes while preserving non-disk paths intact.
pub fn strip_windows_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            let b = stripped.as_bytes();
            if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\' {
                return stripped.to_string();
            }
        }
        raw.into_owned()
    }
    #[cfg(not(windows))]
    {
        raw.into_owned()
    }
}

/// Rejects symlinks/reparse points when the path already exists.
pub fn ensure_not_symlink(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("No se permiten enlaces simbólicos en esta operación.".to_string());
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("No se pudo verificar la ruta del archivo.".to_string()),
    }
}

/// Canonicalizes both `root` and `candidate` and verifies component-wise containment.
pub fn ensure_within_dir(root: &Path, candidate: &Path) -> Result<PathBuf, String> {
    let canonical_root = fs::canonicalize(root)
        .map_err(|_| "No se pudo resolver el directorio raíz autorizado.".to_string())?;
    let canonical_candidate = fs::canonicalize(candidate)
        .map_err(|_| "No se pudo resolver la ruta solicitada.".to_string())?;

    if !canonical_candidate.starts_with(&canonical_root) {
        return Err("La ruta solicitada escapa del directorio permitido.".to_string());
    }

    Ok(canonical_candidate)
}

/// Verifies PDF header magic bytes (`%PDF-`) within the initial 1024 bytes.
pub fn validate_pdf_magic(header: &[u8]) -> bool {
    let window = &header[..header.len().min(1024)];
    window.windows(5).any(|w| w == b"%PDF-")
}

/// Verifies ZIP local file header magic bytes (`PK\x03\x04`) required by EPUB archives.
pub fn validate_epub_magic(header: &[u8]) -> bool {
    header.len() >= 4 && &header[..4] == b"PK\x03\x04"
}

/// Verifies WebP RIFF container header magic bytes (`RIFF<size>WEBP<VP8 |VP8L|VP8X>`).
/// Safe for both complete payloads and truncated header prefixes (e.g. 1024-byte samples).
pub fn validate_webp_magic(bytes: &[u8]) -> bool {
    if bytes.len() < 16 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return false;
    }
    let riff_size = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    if riff_size < 8 {
        return false;
    }
    matches!(&bytes[12..16], b"VP8 " | b"VP8L" | b"VP8X")
}

/// Verifies a complete WebP RIFF container buffer, checking header FourCC and exact
/// declared RIFF payload length (allowing optional even-byte padding).
pub fn validate_webp_container(bytes: &[u8]) -> bool {
    if !validate_webp_magic(bytes) {
        return false;
    }
    let riff_size = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as u64;
    let Some(declared_total) = riff_size.checked_add(8) else {
        return false;
    };
    let padded_total = if riff_size % 2 == 1 {
        match declared_total.checked_add(1) {
            Some(v) => v,
            None => return false,
        }
    } else {
        declared_total
    };
    let actual_len = bytes.len() as u64;
    actual_len == declared_total || actual_len == padded_total
}

/// Verifies supported raster cover image magic bytes (PNG, JPEG, or WebP).
pub fn validate_raster_image_magic(bytes: &[u8]) -> bool {
    const PNG_SIG: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    const JPEG_SIG: [u8; 3] = [0xFF, 0xD8, 0xFF];
    bytes.starts_with(&PNG_SIG) || bytes.starts_with(&JPEG_SIG) || validate_webp_magic(bytes)
}

fn is_valid_cover_style(style: &str) -> bool {
    matches!(
        style,
        "editorial"
            | "minimal"
            | "framed"
            | "grid"
            | "paper"
            | "gradient"
            | "swiss"
            | "orbit"
            | "manifesto"
            | "collage"
            | "compass"
            | "horizon"
            | "arc"
            | "bauhaus"
            | "network"
    )
}

fn is_valid_cover_palette(palette: &str) -> bool {
    matches!(
        palette,
        "indigo"
            | "emerald"
            | "plum"
            | "terracotta"
            | "crimson"
            | "ocean"
            | "slate"
            | "ivory"
            | "sage"
            | "amber"
            | "obsidian"
            | "cobalt"
            | "forest"
            | "sand"
            | "blush"
    )
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct CoverPresetV2Payload {
    v: u8,
    style: String,
    palette: String,
    font: Option<String>,
    size: Option<String>,
    align: Option<String>,
    pattern: Option<String>,
    bg: Option<String>,
    accent: Option<String>,
    #[serde(rename = "showAuthor")]
    show_author: Option<bool>,
    #[serde(rename = "showBadge")]
    show_badge: Option<bool>,
}

/// Validates a dynamic editorial cover preset (`<style>:<palette>` or v2 JSON config)
/// against strict allowlists and color bounds.
pub fn validate_cover_preset(preset: &str) -> Result<(), String> {
    if preset.is_empty() || preset.len() > 512 || preset.chars().any(|ch| ch.is_control()) {
        return Err("Plantilla de portada inválida.".to_string());
    }

    if preset.starts_with('{') {
        if !preset.starts_with("{\"v\":2,") || !preset.ends_with('}') {
            return Err("Formato de plantilla de portada v2 inválido.".to_string());
        }
        let parsed: CoverPresetV2Payload = serde_json::from_str(preset)
            .map_err(|_| "Configuración de plantilla de portada no válida.".to_string())?;
        if parsed.v != 2 {
            return Err("Versión de plantilla de portada no soportada.".to_string());
        }
        if !is_valid_cover_style(&parsed.style) || !is_valid_cover_palette(&parsed.palette) {
            return Err("Plantilla o paleta de portada no reconocida.".to_string());
        }
        if let Some(ref font) = parsed.font {
            if !matches!(font.as_str(), "serif" | "sans" | "mono") {
                return Err("Tipografía de portada no reconocida.".to_string());
            }
        }
        if let Some(ref size) = parsed.size {
            if !matches!(size.as_str(), "sm" | "md" | "lg" | "xl") {
                return Err("Tamaño de texto de portada no reconocido.".to_string());
            }
        }
        if let Some(ref align) = parsed.align {
            if !matches!(align.as_str(), "left" | "center" | "right") {
                return Err("Alineación de portada no reconocida.".to_string());
            }
        }
        if let Some(ref pattern) = parsed.pattern {
            if !matches!(
                pattern.as_str(),
                "none" | "dots" | "lines" | "grid" | "diagonal"
            ) {
                return Err("Trama de portada no reconocida.".to_string());
            }
        }
        if let Some(ref bg) = parsed.bg {
            validate_hex_color(bg)?;
        }
        if let Some(ref accent) = parsed.accent {
            validate_hex_color(accent)?;
        }
        let _ = (parsed.show_author, parsed.show_badge);
        return Ok(());
    }

    if preset.len() > 64 {
        return Err("Plantilla de portada inválida.".to_string());
    }
    let Some((style, palette)) = preset.split_once(':') else {
        return Err("Formato de plantilla de portada inválido.".to_string());
    };
    if !is_valid_cover_style(style) || !is_valid_cover_palette(palette) {
        return Err("Plantilla o paleta de portada no reconocida.".to_string());
    }
    Ok(())
}

pub fn validate_iso_date_key(date: &str) -> Result<(), String> {
    crate::time::parse_iso_date_to_days(date)
        .map(|_| ())
        .map_err(String::from)
}

pub fn validate_hex_color(color: &str) -> Result<(), String> {
    let bytes = color.as_bytes();
    if bytes.len() != 7 || bytes[0] != b'#' || !bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        return Err("Color hexadecimal inválido (esperado #RRGGBB).".to_string());
    }
    Ok(())
}

pub fn is_forbidden_folder_char(ch: char) -> bool {
    ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*')
}

pub fn sanitize_note_folder_segments(raw: &str) -> Vec<String> {
    raw.split(['/', '\\'])
        .filter_map(|seg| {
            let trimmed_raw = seg.trim();
            if trimmed_raw.is_empty() || trimmed_raw == "." || trimmed_raw == ".." {
                return None;
            }
            let cleaned: String = trimmed_raw
                .chars()
                .map(|ch| {
                    if is_forbidden_folder_char(ch) {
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
            if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
                return None;
            }
            let limited: String = trimmed
                .chars()
                .take(MAX_NOTE_FOLDER_SEGMENT_CHARS)
                .collect();
            let final_seg = limited.trim_matches(|ch: char| ch == '.' || ch == ' ');
            if final_seg.is_empty() || final_seg == "." || final_seg == ".." {
                None
            } else if is_windows_reserved_name(final_seg) {
                Some(format!("_{final_seg}"))
            } else {
                Some(final_seg.to_string())
            }
        })
        .take(MAX_NOTE_FOLDER_DEPTH)
        .collect()
}

pub fn sanitize_note_folder(raw: &str) -> String {
    sanitize_note_folder_segments(raw).join("/")
}

/// Builds a bounded, operator-safe SQLite FTS5 prefix match expression.
pub fn sanitize_fts_query(raw: &str) -> String {
    let cleaned_input: String = raw
        .chars()
        .filter(|ch| !ch.is_control())
        .take(MAX_FTS_QUERY_CHARS)
        .collect();

    cleaned_input
        .split_whitespace()
        .filter_map(|token| {
            let stripped: String = token
                .chars()
                .filter(|ch| !matches!(ch, '"' | '*' | '^' | '(' | ')' | ':' | '\''))
                .collect();
            let trimmed = stripped.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(format!("\"{trimmed}\"*"))
            }
        })
        .take(MAX_FTS_TOKENS)
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn clamp_limit(limit: Option<i64>, default_val: i64, max_val: i64) -> i64 {
    match limit {
        Some(v) if v > 0 => v.min(max_val),
        _ => default_val,
    }
}

fn contains_disallowed_url_chars(raw: &str) -> bool {
    raw.chars().any(|ch| {
        ch.is_control()
            || matches!(
                ch,
                '\u{0000}'..='\u{001F}'
                    | '\u{007F}'..='\u{009F}'
                    | '\u{061C}'
                    | '\u{200E}'
                    | '\u{200F}'
                    | '\u{202A}'..='\u{202E}'
                    | '\u{2066}'..='\u{2069}'
            )
    })
}

fn normalize_url_host(host: &str) -> Result<String, String> {
    let host_lower = host.to_ascii_lowercase();
    if host_lower.is_empty() || host_lower.contains("..") {
        return Err("La URL contiene un host inválido.".to_string());
    }
    let host_norm = host_lower.trim_end_matches('.');
    if host_norm.is_empty() {
        return Err("La URL contiene un host inválido.".to_string());
    }
    Ok(host_norm.to_string())
}

fn is_disallowed_local_host(host_norm: &str) -> bool {
    host_norm == "localhost"
        || host_norm.ends_with(".localhost")
        || host_norm.ends_with(".local")
        || host_norm.ends_with(".internal")
}

fn ipv4_from_last_two_segments(segs: [u16; 8]) -> std::net::Ipv4Addr {
    std::net::Ipv4Addr::new(
        (segs[6] >> 8) as u8,
        segs[6] as u8,
        (segs[7] >> 8) as u8,
        segs[7] as u8,
    )
}

fn ipv4_from_6to4(segs: [u16; 8]) -> std::net::Ipv4Addr {
    std::net::Ipv4Addr::new(
        (segs[1] >> 8) as u8,
        segs[1] as u8,
        (segs[2] >> 8) as u8,
        segs[2] as u8,
    )
}

fn is_ipv4_translated(segs: [u16; 8]) -> bool {
    // ::ffff:0:0:0/96
    segs[0..4] == [0; 4] && segs[4] == 0xffff && segs[5] == 0
}

fn is_nat64_well_known(segs: [u16; 8]) -> bool {
    // 64:ff9b::/96
    segs[0] == 0x0064 && segs[1] == 0xff9b && segs[2..6] == [0; 4]
}

fn is_nat64_local_use(segs: [u16; 8]) -> bool {
    // 64:ff9b:1::/48
    segs[0] == 0x0064 && segs[1] == 0xff9b && segs[2] == 0x0001
}

fn is_blocked_external_ipv4(v4: std::net::Ipv4Addr) -> bool {
    v4.is_loopback() || v4.is_unspecified() || v4.octets()[0] == 0
}

/// Validates an external browser URL: strictly `http:` or `https:`, disallowing embedded
/// credentials, control/bidi characters, localhost, `*.localhost`, `*.local`, `*.internal`,
/// `0.0.0.0/8`, and loopback/unspecified/embedded-loopback IPv6 forms.
pub fn validate_external_http_url(raw: &str) -> Result<Url, String> {
    if contains_disallowed_url_chars(raw) {
        return Err("URL externa inválida.".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("URL externa inválida.".to_string());
    }

    let parsed = Url::parse(trimmed).map_err(|_| "URL externa malformada.".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Solo se permite abrir enlaces http:// o https://.".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("No se permiten credenciales incrustadas en la URL.".to_string());
    }

    let Some(host) = parsed.host_str() else {
        return Err("La URL externa no contiene un host válido.".to_string());
    };
    let host_norm = normalize_url_host(host)?;
    if is_disallowed_local_host(&host_norm) || host_norm == "0.0.0.0" || host_norm == "[::]" {
        return Err(
            "No se permite abrir URLs locales o internas desde contenido externo.".to_string(),
        );
    }

    let bare_host = host_norm.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = bare_host.parse::<IpAddr>() {
        let is_blocked = match ip {
            IpAddr::V4(v4) => is_blocked_external_ipv4(v4),
            IpAddr::V6(v6) => {
                let segs = v6.segments();
                let mapped_blocked = v6.to_ipv4_mapped().is_some_and(is_blocked_external_ipv4);
                let compat_blocked = segs[0..6] == [0; 6]
                    && is_blocked_external_ipv4(ipv4_from_last_two_segments(segs));
                let translated_blocked = is_ipv4_translated(segs)
                    && is_blocked_external_ipv4(ipv4_from_last_two_segments(segs));
                let nat64_wk_blocked = is_nat64_well_known(segs)
                    && is_blocked_external_ipv4(ipv4_from_last_two_segments(segs));
                let nat64_local_blocked = is_nat64_local_use(segs);
                let sixtofour_blocked =
                    segs[0] == 0x2002 && is_blocked_external_ipv4(ipv4_from_6to4(segs));
                v6.is_loopback()
                    || v6.is_unspecified()
                    || mapped_blocked
                    || compat_blocked
                    || translated_blocked
                    || nat64_wk_blocked
                    || nat64_local_blocked
                    || sixtofour_blocked
            }
        };
        if is_blocked {
            return Err("No se permite abrir direcciones de loopback.".to_string());
        }
    }

    Ok(parsed)
}

fn is_forbidden_ssrf_ipv4(v4: std::net::Ipv4Addr) -> bool {
    let oct = v4.octets();
    v4.is_unspecified()
        || v4.is_loopback()
        || v4.is_private()
        || v4.is_link_local()
        || v4.is_multicast()
        || v4.is_broadcast()
        // 0.0.0.0/8 ("this host on this network")
        || oct[0] == 0
        // 100.64.0.0/10 (Carrier-Grade NAT)
        || (oct[0] == 100 && (oct[1] & 0b1100_0000) == 64)
        // 192.0.0.0/24 (IETF Protocol Assignments) & 192.0.2.0/24 (TEST-NET-1)
        || (oct[0] == 192 && oct[1] == 0 && (oct[2] == 0 || oct[2] == 2))
        // 192.88.99.0/24 (Deprecated 6to4 relay anycast)
        || (oct[0] == 192 && oct[1] == 88 && oct[2] == 99)
        // 198.18.0.0/15 (Benchmarking)
        || (oct[0] == 198 && (oct[1] == 18 || oct[1] == 19))
        // 198.51.100.0/24 (TEST-NET-2)
        || (oct[0] == 198 && oct[1] == 51 && oct[2] == 100)
        // 203.0.113.0/24 (TEST-NET-3)
        || (oct[0] == 203 && oct[1] == 0 && oct[2] == 113)
        // 240.0.0.0/4 (Reserved for future use)
        || oct[0] >= 240
}

/// Returns true for loopback, private, link-local, metadata, CGNAT, multicast,
/// reserved, documentation, NAT64, 6to4, Teredo, ORCHID, or unspecified IPs (SSRF protection).
pub fn is_forbidden_ssrf_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_forbidden_ssrf_ipv4(v4),
        IpAddr::V6(v6) => {
            if v6.is_unspecified() || v6.is_loopback() || v6.is_multicast() {
                return true;
            }
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_forbidden_ssrf_ipv4(mapped);
            }
            let segs = v6.segments();
            // IPv4-compatible IPv6 (::/96)
            if segs[0..6] == [0; 6] {
                return is_forbidden_ssrf_ipv4(ipv4_from_last_two_segments(segs));
            }
            // IPv4-translated (::ffff:0:0:0/96)
            if is_ipv4_translated(segs) {
                return true;
            }
            // NAT64 well-known prefix 64:ff9b::/96
            if is_nat64_well_known(segs) {
                return true;
            }
            // NAT64 local-use prefix 64:ff9b:1::/48
            if is_nat64_local_use(segs) {
                return true;
            }
            // Discard-only 100::/64 (RFC 6666)
            if segs[0] == 0x0100 && segs[1..4] == [0; 3] {
                return true;
            }
            // Teredo 2001:0000::/32
            if segs[0] == 0x2001 && segs[1] == 0x0000 {
                return true;
            }
            // Benchmarking 2001:2::/48
            if segs[0] == 0x2001 && segs[1] == 0x0002 && segs[2] == 0x0000 {
                return true;
            }
            // ORCHID 2001:10::/28 & ORCHIDv2 2001:20::/28
            if segs[0] == 0x2001 && matches!(segs[1] & 0xfff0, 0x0010 | 0x0020) {
                return true;
            }
            // Documentation 2001:db8::/32
            if segs[0] == 0x2001 && segs[1] == 0x0db8 {
                return true;
            }
            // 6to4 2002::/16
            if segs[0] == 0x2002 {
                return true;
            }
            // Documentation 3fff::/20 (RFC 9637)
            if segs[0] == 0x3fff && (segs[1] & 0xf000) == 0 {
                return true;
            }
            // Unique Local Address fc00::/7
            if (segs[0] & 0xfe00) == 0xfc00 {
                return true;
            }
            // Link-local fe80::/10
            if (segs[0] & 0xffc0) == 0xfe80 {
                return true;
            }
            // Deprecated site-local fec0::/10
            if (segs[0] & 0xffc0) == 0xfec0 {
                return true;
            }
            false
        }
    }
}

/// Validates a URL intended for server-side HTTP/HTTPS fetching (strict anti-SSRF).
pub fn validate_web_fetch_url(raw: &str) -> Result<Url, String> {
    if contains_disallowed_url_chars(raw) {
        return Err("URL de descarga inválida.".to_string());
    }
    let parsed = validate_external_http_url(raw)?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("No se permiten credenciales incrustadas en la URL.".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "La URL no contiene un host válido.".to_string())?;
    let host_norm = normalize_url_host(host)?;
    if is_disallowed_local_host(&host_norm) {
        return Err("No se permite descargar desde hosts locales o internos.".to_string());
    }

    let bare_host = host_norm.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = bare_host.parse::<IpAddr>() {
        if is_forbidden_ssrf_ip(ip) {
            return Err(
                "No se permite descargar desde direcciones IP privadas o locales.".to_string(),
            );
        }
    }

    Ok(parsed)
}

fn is_tracking_query_param(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    lower.starts_with("utm_")
        || matches!(
            lower.as_str(),
            "fbclid" | "gclid" | "mc_cid" | "mc_eid" | "ref_src" | "igshid"
        )
}

/// Normalizes an article `source_url` for storage and duplicate detection:
/// validates `http(s)`, strips fragments, removes tracking query parameters,
/// and trims trailing slashes on non-root paths.
pub fn normalize_article_source_url(raw: &str) -> Result<String, String> {
    let mut parsed = validate_external_http_url(raw)?;
    parsed.set_fragment(None);

    let kept_pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(k, _)| !is_tracking_query_param(k))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if parsed.query().is_some() {
        if kept_pairs.is_empty() {
            parsed.set_query(None);
        } else {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            for (k, v) in kept_pairs {
                serializer.append_pair(&k, &v);
            }
            parsed.set_query(Some(&serializer.finish()));
        }
    }

    let path = parsed.path().to_string();
    if path.len() > 1 && path.ends_with('/') {
        let trimmed = path.trim_end_matches('/');
        parsed.set_path(if trimmed.is_empty() { "/" } else { trimmed });
    }

    let out = parsed.to_string();
    if out.len() > 2048 {
        return Err("La URL de origen excede la longitud máxima permitida.".to_string());
    }
    Ok(out)
}

/// Validates an optional user rating in the inclusive range 1..=5.
pub fn validate_item_rating(rating: i64) -> Result<i64, String> {
    if (1..=5).contains(&rating) {
        Ok(rating)
    } else {
        Err("La calificación debe ser un número entero entre 1 y 5.".to_string())
    }
}

/// Validates an optional bibliographic publication year in the inclusive range 1..=2100.
pub fn validate_publication_year(year: i64) -> Result<i64, String> {
    if (1..=2100).contains(&year) {
        Ok(year)
    } else {
        Err("El año de publicación debe estar entre 1 y 2100.".to_string())
    }
}

/// Validates and normalizes an optional reading timestamp (`started_at` / `finished_at`).
/// Accepts a `YYYY-MM-DD` local date key (normalized to `YYYY-MM-DDT12:00:00.000Z`)
/// or an ISO timestamp beginning with a valid `YYYY-MM-DD` followed by `T` or space.
pub fn normalize_optional_item_timestamp(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > 64 || trimmed.chars().any(|ch| ch.is_control()) {
        return Err("La fecha proporcionada no es válida.".to_string());
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() < 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[0..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return Err("Formato de fecha inválido (esperado YYYY-MM-DD o ISO-8601).".to_string());
    }
    let year: i64 = trimmed[0..4]
        .parse()
        .map_err(|_| "Año de fecha inválido.".to_string())?;
    let month: i64 = trimmed[5..7]
        .parse()
        .map_err(|_| "Mes de fecha inválido.".to_string())?;
    let day: i64 = trimmed[8..10]
        .parse()
        .map_err(|_| "Día de fecha inválido.".to_string())?;
    if !(1900..=2200).contains(&year) || !(1..=12).contains(&month) {
        return Err("Fecha fuera de rango válido.".to_string());
    }
    let max_day = crate::time::days_in_month(year, month);
    if !(1..=max_day).contains(&day) {
        return Err("Día inválido para el mes especificado.".to_string());
    }
    if bytes.len() == 10 {
        return Ok(Some(format!("{trimmed}T12:00:00.000Z")));
    }
    if bytes[10] != b'T' && bytes[10] != b' ' {
        return Err("Formato de fecha inválido (esperado YYYY-MM-DD o ISO-8601).".to_string());
    }
    let rest = &bytes[11..];
    if rest.len() < 8
        || rest[2] != b':'
        || rest[5] != b':'
        || !rest[0..2].iter().all(u8::is_ascii_digit)
        || !rest[3..5].iter().all(u8::is_ascii_digit)
        || !rest[6..8].iter().all(u8::is_ascii_digit)
    {
        return Err("Hora inválida en la marca de tiempo (esperado HH:MM:SS).".to_string());
    }
    let hour = (rest[0] - b'0') * 10 + (rest[1] - b'0');
    let minute = (rest[3] - b'0') * 10 + (rest[4] - b'0');
    let second = (rest[6] - b'0') * 10 + (rest[7] - b'0');
    if hour > 23 || minute > 59 || second > 59 {
        return Err("Hora fuera de rango válido en la marca de tiempo.".to_string());
    }
    let mut idx = 8usize;
    if idx < rest.len() && rest[idx] == b'.' {
        idx += 1;
        let frac_start = idx;
        while idx < rest.len() && rest[idx].is_ascii_digit() {
            idx += 1;
        }
        let frac_len = idx - frac_start;
        if frac_len == 0 || frac_len > 9 {
            return Err("Fracción de segundos inválida en la marca de tiempo.".to_string());
        }
    }
    if idx < rest.len() {
        match rest[idx] {
            b'Z' => {
                if idx + 1 != rest.len() {
                    return Err("Sufijo de zona horaria inválido.".to_string());
                }
            }
            b'+' | b'-' => {
                let tz = &rest[idx + 1..];
                if tz.len() != 5
                    || tz[2] != b':'
                    || !tz[0..2].iter().all(u8::is_ascii_digit)
                    || !tz[3..5].iter().all(u8::is_ascii_digit)
                {
                    return Err(
                        "Desplazamiento de zona horaria inválido (esperado ±HH:MM).".to_string()
                    );
                }
                let tz_hour = (tz[0] - b'0') * 10 + (tz[1] - b'0');
                let tz_min = (tz[3] - b'0') * 10 + (tz[4] - b'0');
                if tz_hour > 14 || tz_min > 59 {
                    return Err("Desplazamiento de zona horaria fuera de rango.".to_string());
                }
            }
            _ => {
                return Err("Sufijo de marca de tiempo inválido.".to_string());
            }
        }
    }
    Ok(Some(trimmed.to_string()))
}

/// Validates an optional SHA-256 digest (64 ASCII hex chars), normalizing to lowercase.
pub fn validate_optional_file_hash(
    raw: Option<String>,
) -> Result<Option<String>, crate::error::AppError> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(crate::error::AppError::validation(
            "El hash SHA-256 del archivo no es válido.",
        ));
    }
    Ok(Some(trimmed.to_ascii_lowercase()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_windows_reserved_device_names() {
        assert!(is_windows_reserved_name("CON"));
        assert!(is_windows_reserved_name("nul.md"));
        assert!(is_windows_reserved_name("Com1.pdf"));
        assert!(is_windows_reserved_name("lpt9"));
        assert!(is_windows_reserved_name("CONIN$"));
        assert!(is_windows_reserved_name("conout$.pdf"));
        assert!(is_windows_reserved_name("CLOCK$"));
        assert!(!is_windows_reserved_name("console"));
        assert!(!is_windows_reserved_name("notes"));
    }

    #[test]
    fn validates_book_and_cover_paths_strictly() {
        assert!(
            validate_book_relative_path("books/550e8400-e29b-41d4-a716-446655440000.pdf").is_ok()
        );
        assert!(validate_book_relative_path("books/item_1.epub").is_ok());
        assert!(validate_book_relative_path("books/../library.db").is_err());
        assert!(validate_book_relative_path("books/sub/book.pdf").is_err());
        assert!(validate_book_relative_path("books/payload.bat").is_err());
        assert!(validate_book_relative_path("books/CON.pdf").is_err());
        assert!(validate_book_relative_path("covers/abc.webp").is_err());

        assert!(validate_cover_relative_path("covers/item_1.webp").is_ok());
        assert!(validate_cover_relative_path("covers/../library.db").is_err());
        assert!(validate_cover_relative_path("covers/icon.svg").is_err());
        assert!(validate_cover_relative_path("books/item_1.pdf").is_err());
    }

    #[test]
    fn rejects_unc_and_ads_paths() {
        assert!(reject_unsafe_os_path(Path::new(r"\\attacker.example\share\book.pdf")).is_err());
        assert!(reject_unsafe_os_path(Path::new("//attacker.example/share/book.pdf")).is_err());
        assert!(
            reject_unsafe_os_path(Path::new(r"\\?\UNC\attacker.example\share\book.pdf")).is_err()
        );
        assert!(reject_unsafe_os_path(Path::new(r"\\.\PhysicalDrive0")).is_err());
        assert!(reject_unsafe_os_path(Path::new(r"C:\tmp\evil.exe:.md")).is_err());
        assert!(reject_unsafe_os_path(Path::new("CON.pdf")).is_err());
        assert!(reject_unsafe_os_path(Path::new("nul.md")).is_err());
        assert!(reject_unsafe_os_path(Path::new("bad\0name.pdf")).is_err());
        assert!(reject_unsafe_os_path(Path::new("CONIN$.txt")).is_err());
        assert!(reject_unsafe_os_path(Path::new("C:relative.pdf")).is_err());
        assert!(reject_unsafe_os_path(Path::new("valid_note.md")).is_ok());

        #[cfg(windows)]
        {
            assert!(reject_unsafe_os_path(Path::new(r"\\?\C:\Users\Documents\book.pdf")).is_ok());
            assert!(reject_unsafe_os_path(Path::new(r"C:\Users\Documents\book.pdf")).is_ok());
            assert!(reject_unsafe_os_path(Path::new(r"C:")).is_err());
            assert!(reject_unsafe_os_path(Path::new(r"\\?\C:\tmp\evil.exe:.md")).is_err());
            assert!(reject_unsafe_os_path(Path::new(r"\\?\C:\tmp\CON.pdf")).is_err());
            assert_eq!(
                strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Users\Documents\book.pdf")),
                r"C:\Users\Documents\book.pdf"
            );
        }
    }

    #[test]
    fn validates_magic_bytes() {
        assert!(validate_pdf_magic(b"%PDF-1.7\n..."));
        assert!(validate_pdf_magic(b"\xef\xbb\xbf%PDF-2.0"));
        assert!(!validate_pdf_magic(b"MZ\x90\x00not a pdf"));

        assert!(validate_epub_magic(b"PK\x03\x04\x14\x00"));
        assert!(!validate_epub_magic(b"<html>fake epub</html>"));

        assert!(validate_webp_magic(b"RIFF\x24\x00\x00\x00WEBPVP8 "));
        assert!(validate_webp_magic(b"RIFF\x24\x00\x00\x00WEBPVP8L"));
        assert!(validate_webp_magic(b"RIFF\x24\x00\x00\x00WEBPVP8X"));
        assert!(!validate_webp_magic(b"RIFF\x04\x00\x00\x00WEBPVP8 "));
        assert!(!validate_webp_magic(b"RIFF\x24\x00\x00\x00WEBPFAKE"));
        assert!(!validate_webp_magic(b"RIFF\x0c\x00\x00\x00WEBP"));
        assert!(!validate_webp_magic(
            b"<svg xmlns='http://www.w3.org/2000/svg'/>"
        ));

        assert!(validate_webp_container(
            b"RIFF\x0c\x00\x00\x00WEBPVP8 \x00\x00\x00\x00"
        ));
        assert!(validate_webp_container(
            b"RIFF\x0d\x00\x00\x00WEBPVP8L\x00\x00\x00\x00\x00\x00"
        ));
        assert!(!validate_webp_container(
            b"RIFF\x0c\x00\x00\x00WEBPVP8 \x00\x00\x00\x00X"
        ));
        assert!(!validate_webp_container(
            b"RIFF\x24\x00\x00\x00WEBPVP8 \x00\x00\x00\x00"
        ));

        assert!(validate_raster_image_magic(
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
        ));
        assert!(validate_raster_image_magic(b"\xFF\xD8\xFF\xE0\x00\x10JFIF"));
        assert!(validate_raster_image_magic(b"RIFF\x24\x00\x00\x00WEBPVP8 "));
        assert!(!validate_raster_image_magic(
            b"<svg xmlns='http://www.w3.org/2000/svg'/>"
        ));
        assert!(!validate_raster_image_magic(b"<html>not an image</html>"));
        assert!(!validate_raster_image_magic(b"%PDF-1.7"));
        assert!(!validate_raster_image_magic(b""));
    }

    #[test]
    fn validates_cover_presets_strictly() {
        assert!(validate_cover_preset("editorial:indigo").is_ok());
        assert!(validate_cover_preset("minimal:ivory").is_ok());
        assert!(validate_cover_preset("framed:crimson").is_ok());
        assert!(validate_cover_preset("grid:sage").is_ok());
        assert!(validate_cover_preset("paper:amber").is_ok());
        assert!(validate_cover_preset("gradient:obsidian").is_ok());
        assert!(validate_cover_preset("swiss:forest").is_ok());
        assert!(validate_cover_preset("orbit:ivory").is_ok());
        assert!(validate_cover_preset("manifesto:obsidian").is_ok());
        assert!(validate_cover_preset("collage:sand").is_ok());
        assert!(validate_cover_preset("compass:cobalt").is_ok());
        assert!(validate_cover_preset("horizon:forest").is_ok());
        assert!(validate_cover_preset("arc:plum").is_ok());
        assert!(validate_cover_preset("bauhaus:ivory").is_ok());
        assert!(validate_cover_preset("network:ivory").is_ok());
        assert!(validate_cover_preset("minimal:blush").is_ok());
        assert!(validate_cover_preset(
            r##"{"v":2,"style":"swiss","palette":"indigo","font":"sans","size":"xl","align":"center","pattern":"diagonal","bg":"#1a1a2e","accent":"#f59e0b","showAuthor":false,"showBadge":true}"##
        )
        .is_ok());
        assert!(validate_cover_preset("").is_err());
        assert!(validate_cover_preset("editorial").is_err());
        assert!(validate_cover_preset("editorial:indigo:extra").is_err());
        assert!(validate_cover_preset("unknown:indigo").is_err());
        assert!(validate_cover_preset("editorial:neon").is_err());
        assert!(validate_cover_preset("Editorial:indigo").is_err());
        assert!(
            validate_cover_preset(r#"{"v":2,"style":"swiss","palette":"indigo","extra":1}"#)
                .is_err()
        );
        assert!(
            validate_cover_preset(r#"{"v":2,"style":"swiss","palette":"indigo","bg":"red"}"#)
                .is_err()
        );
        assert!(validate_cover_preset(
            r#"{"v":2,"style":"swiss","palette":"indigo","size":"huge"}"#
        )
        .is_err());
        assert!(validate_cover_preset(r#"{"v":1,"style":"swiss","palette":"indigo"}"#).is_err());
    }

    #[test]
    fn validates_external_urls() {
        assert!(validate_external_http_url("https://example.org/docs?a=1").is_ok());
        assert!(validate_external_http_url("http://example.org").is_ok());
        assert!(validate_external_http_url("javascript:alert(1)").is_err());
        assert!(validate_external_http_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_external_http_url("http://ipc.localhost/invoke").is_err());
        assert!(validate_external_http_url("http://asset.localhost/covers/a.webp").is_err());
        assert!(validate_external_http_url("http://127.0.0.1:1420").is_err());
        assert!(validate_external_http_url("http://localhost:8080").is_err());
        assert!(validate_external_http_url("http://[::ffff:127.0.0.1]/admin").is_err());
        assert!(validate_external_http_url("http://[::ffff:7f00:1]/admin").is_err());
        assert!(validate_external_http_url("http://[::ffff:0.0.0.0]/").is_err());
        assert!(validate_external_http_url("http://[0:0:0:0:0:ffff:7f00:1]/").is_err());
        assert!(validate_external_http_url("http://[::127.0.0.1]/").is_err());
        assert!(validate_external_http_url("http://0.1.2.3/").is_err());
        assert!(validate_external_http_url("http://[::ffff:0.1.2.3]/").is_err());
        assert!(validate_external_http_url("http://[::0.1.2.3]/").is_err());
        assert!(validate_external_http_url("http://[::ffff:0:127.0.0.1]/").is_err());
        assert!(validate_external_http_url("http://[64:ff9b::127.0.0.1]/").is_err());
        assert!(validate_external_http_url("http://[64:ff9b:1::127.0.0.1]/").is_err());
        assert!(validate_external_http_url("http://[2002:7f00:0001::1]/").is_err());
        assert!(validate_external_http_url("http://[2002:0000:0001::1]/").is_err());
        assert!(validate_external_http_url("http://user:pass@example.org/").is_err());
        assert!(validate_external_http_url("http://localhost./").is_err());
        assert!(validate_external_http_url("http://foo.local./").is_err());
        assert!(validate_external_http_url("http://foo.internal./").is_err());
        assert!(validate_external_http_url("http://foo..example.org/").is_err());
        assert!(validate_external_http_url("https://example.org/\u{202E}fdp.exe").is_err());
        assert!(validate_external_http_url("https://example.org/\u{200E}").is_err());
        assert!(validate_external_http_url("https://example.org/\u{0085}").is_err());
        assert!(validate_external_http_url("https://[2606:4700:4700::1111]/").is_ok());
    }

    #[test]
    fn validates_web_fetch_ssrf_and_normalizes_article_urls() {
        assert!(is_forbidden_ssrf_ip("127.0.0.1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("10.0.0.5".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("172.16.0.1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("192.168.1.10".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("192.88.99.1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("169.254.169.254".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("100.64.0.1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("0.0.0.0".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("224.0.0.1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("fc00::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("fe80::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("fec0::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("100::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip(
            "::ffff:169.254.169.254".parse().unwrap()
        ));
        assert!(is_forbidden_ssrf_ip(
            "::ffff:0:93.184.216.34".parse().unwrap()
        ));
        assert!(is_forbidden_ssrf_ip("64:ff9b::127.0.0.1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("64:ff9b:1::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("2002:5db8:d822::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip(
            "2001:0000:4136:e378::1".parse().unwrap()
        ));
        assert!(is_forbidden_ssrf_ip("2001:2::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("2001:10::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("2001:20::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("3fff::1".parse().unwrap()));
        assert!(is_forbidden_ssrf_ip("3fff:0fff::1".parse().unwrap()));
        assert!(!is_forbidden_ssrf_ip("3fff:1000::1".parse().unwrap()));
        assert!(!is_forbidden_ssrf_ip("2001:30::1".parse().unwrap()));
        assert!(!is_forbidden_ssrf_ip("192.88.100.1".parse().unwrap()));
        assert!(!is_forbidden_ssrf_ip("93.184.216.34".parse().unwrap()));
        assert!(!is_forbidden_ssrf_ip(
            "2606:4700:4700::1111".parse().unwrap()
        ));

        assert!(validate_web_fetch_url("https://example.org/post").is_ok());
        assert!(validate_web_fetch_url("http://user:pass@example.org/post").is_err());
        assert!(validate_web_fetch_url("http://service.local/api").is_err());
        assert!(validate_web_fetch_url("http://service.local./api").is_err());
        assert!(validate_web_fetch_url("http://metadata.internal/latest").is_err());
        assert!(validate_web_fetch_url("http://metadata.internal./latest").is_err());
        assert!(validate_web_fetch_url("https://example.org/\u{2066}hidden").is_err());
        assert!(validate_web_fetch_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_web_fetch_url("http://192.168.1.1/").is_err());
        assert!(validate_web_fetch_url("http://[fe80::1]/").is_err());

        assert_eq!(
            normalize_article_source_url(
                "https://example.org/articles/rust-async/?utm_source=hn&id=42&fbclid=abc#section-2"
            )
            .unwrap(),
            "https://example.org/articles/rust-async?id=42"
        );
        assert_eq!(
            normalize_article_source_url("https://example.org/post/?utm_medium=email").unwrap(),
            "https://example.org/post"
        );
        assert_eq!(
            normalize_article_source_url("https://example.org/").unwrap(),
            "https://example.org/"
        );
        assert!(normalize_article_source_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn validates_strict_iso_calendar_dates() {
        assert!(validate_iso_date_key("2024-02-29").is_ok());
        assert!(validate_iso_date_key("2026-02-28").is_ok());
        assert!(validate_iso_date_key("2026-02-29").is_err());
        assert!(validate_iso_date_key("2026-02-31").is_err());
        assert!(validate_iso_date_key("2026-04-31").is_err());
        assert!(validate_iso_date_key("2026-+1-+5").is_err());
    }

    #[test]
    fn sanitizes_fts_queries_with_bounds() {
        let huge = "word ".repeat(500);
        let q = sanitize_fts_query(&huge);
        assert_eq!(q.split_whitespace().count(), MAX_FTS_TOKENS);
        assert_eq!(
            sanitize_fts_query("foo\0bar \"baz\":*"),
            "\"foobar\"* \"baz\"*"
        );
    }

    #[test]
    fn sanitizes_note_folders() {
        assert_eq!(
            sanitize_note_folder("../secret/../../Libros/CON/./Notas.."),
            "secret/Libros/_CON/Notas"
        );
        assert_eq!(
            sanitize_note_folder("Notas: 2026/a<b*c/CON"),
            "Notas 2026/a b c/_CON"
        );
        assert_eq!(
            crate::services::export::sanitize_folder_segments("Notas: 2026/a<b*c/CON"),
            vec!["Notas 2026", "a b c", "_CON"]
        );
    }

    #[test]
    fn validates_strict_timestamps_and_sha256_file_hashes() {
        assert_eq!(
            normalize_optional_item_timestamp("2026-12-27").unwrap(),
            Some("2026-12-27T12:00:00.000Z".to_string())
        );
        assert_eq!(
            normalize_optional_item_timestamp("2026-12-27T15:56:59Z").unwrap(),
            Some("2026-12-27T15:56:59Z".to_string())
        );
        assert_eq!(
            normalize_optional_item_timestamp("2026-12-27T15:56:59.123Z").unwrap(),
            Some("2026-12-27T15:56:59.123Z".to_string())
        );
        assert_eq!(
            normalize_optional_item_timestamp("2026-12-27T23:59:59+05:30").unwrap(),
            Some("2026-12-27T23:59:59+05:30".to_string())
        );
        assert_eq!(
            normalize_optional_item_timestamp("2026-12-27T12:00:00+14:00").unwrap(),
            Some("2026-12-27T12:00:00+14:00".to_string())
        );
        assert_eq!(
            normalize_optional_item_timestamp("2026-12-27T12:00:00-14:00").unwrap(),
            Some("2026-12-27T12:00:00-14:00".to_string())
        );
        assert_eq!(
            normalize_optional_item_timestamp("2026-12-27 08:30:00").unwrap(),
            Some("2026-12-27 08:30:00".to_string())
        );
        assert_eq!(normalize_optional_item_timestamp("   ").unwrap(), None);
        assert!(normalize_optional_item_timestamp("2026-12-27T").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27Tgarbage").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27T24:00:00Z").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27T12:60:00Z").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27T23:59:60+05:30").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27T12:00:61Z").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27T12:00:00.Z").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27T12:00:00+15:00").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27T12:00:00-15:00").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27T12:00:00+24:00").is_err());
        assert!(normalize_optional_item_timestamp("2026-12-27T12:00:00Zextra").is_err());

        let upper_hash = "A".repeat(64);
        assert_eq!(
            validate_optional_file_hash(Some(upper_hash)).unwrap(),
            Some("a".repeat(64))
        );
        assert_eq!(validate_optional_file_hash(None).unwrap(), None);
        assert_eq!(
            validate_optional_file_hash(Some("  ".to_string())).unwrap(),
            None
        );
        assert!(validate_optional_file_hash(Some("abc123".to_string())).is_err());
        assert!(validate_optional_file_hash(Some("g".repeat(64))).is_err());
    }
}
