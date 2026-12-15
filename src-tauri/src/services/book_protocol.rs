use crate::services::epub::read_epub_raster_asset;
use crate::services::storage::{validate_stored_book_for_open, MAX_BOOK_READ_BYTES};
use crate::validation::validate_book_relative_path;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::Manager;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ByteRangeSpec {
    Full,
    Partial { start: u64, end: u64 },
    Unsatisfiable,
}

fn response_builder(status: StatusCode) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Accept-Ranges, Content-Length, Content-Type",
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
}

fn empty_error_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    response_builder(status)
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
        return ByteRangeSpec::Full;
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
        let Ok(suffix) = end_trim.parse::<u64>() else {
            return ByteRangeSpec::Unsatisfiable;
        };
        if suffix == 0 {
            return ByteRangeSpec::Unsatisfiable;
        }
        let start = total_len.saturating_sub(suffix);
        return ByteRangeSpec::Partial {
            start,
            end: total_len - 1,
        };
    }

    let Ok(start) = start_trim.parse::<u64>() else {
        return ByteRangeSpec::Unsatisfiable;
    };
    if start >= total_len {
        return ByteRangeSpec::Unsatisfiable;
    }

    let end = if end_trim.is_empty() {
        total_len - 1
    } else {
        let Ok(parsed_end) = end_trim.parse::<u64>() else {
            return ByteRangeSpec::Unsatisfiable;
        };
        if parsed_end < start {
            return ByteRangeSpec::Unsatisfiable;
        }
        parsed_end.min(total_len - 1)
    };

    ByteRangeSpec::Partial { start, end }
}

fn serve_pdf_from_books_dir(
    books_dir: &Path,
    relative_path: &str,
    method: &Method,
    range_header: Option<&str>,
) -> Response<Vec<u8>> {
    let Ok((_stem, ext)) = validate_book_relative_path(relative_path) else {
        return empty_error_response(StatusCode::NOT_FOUND, "Recurso PDF no encontrado.");
    };
    if ext != "pdf" {
        return empty_error_response(StatusCode::NOT_FOUND, "Solo se sirven PDFs en /books/.");
    }

    let Ok(canonical) = validate_stored_book_for_open(books_dir, relative_path) else {
        return empty_error_response(StatusCode::NOT_FOUND, "Archivo PDF no disponible.");
    };

    let Ok(mut file) = File::open(&canonical) else {
        return empty_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "No se pudo abrir el PDF.",
        );
    };
    let Ok(meta) = file.metadata() else {
        return empty_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "No se pudo inspeccionar el PDF.",
        );
    };
    let total_len = meta.len();
    if total_len == 0 || total_len > MAX_BOOK_READ_BYTES {
        return empty_error_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            "El PDF excede el límite permitido (256 MB).",
        );
    }

    match parse_byte_range(range_header, total_len) {
        ByteRangeSpec::Unsatisfiable => response_builder(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_RANGE, format!("bytes */{total_len}"))
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new())),
        ByteRangeSpec::Partial { start, end } => {
            let slice_len = end - start + 1;
            let body = if *method == Method::HEAD {
                Vec::new()
            } else {
                if file.seek(SeekFrom::Start(start)).is_err() {
                    return empty_error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Error posicionando lectura del PDF.",
                    );
                }
                let mut buf = Vec::with_capacity(slice_len as usize);
                if file.take(slice_len).read_to_end(&mut buf).is_err() {
                    return empty_error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Error leyendo rango del PDF.",
                    );
                }
                buf
            };
            response_builder(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, "application/pdf")
                .header(header::ACCEPT_RANGES, "bytes")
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
                let mut buf = Vec::with_capacity(total_len as usize);
                if file
                    .take(MAX_BOOK_READ_BYTES + 1)
                    .read_to_end(&mut buf)
                    .is_err()
                {
                    return empty_error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Error leyendo archivo PDF.",
                    );
                }
                if buf.len() as u64 > MAX_BOOK_READ_BYTES {
                    return empty_error_response(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "El PDF excede el límite permitido (256 MB).",
                    );
                }
                buf
            };
            response_builder(StatusCode::OK)
                .header(header::CONTENT_TYPE, "application/pdf")
                .header(header::ACCEPT_RANGES, "bytes")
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
) -> Response<Vec<u8>> {
    let relative_epub = format!("books/{stem}.epub");
    if validate_book_relative_path(&relative_epub).is_err() {
        return empty_error_response(StatusCode::NOT_FOUND, "EPUB inválido.");
    }
    let Ok(canonical_epub) = validate_stored_book_for_open(books_dir, &relative_epub) else {
        return empty_error_response(StatusCode::NOT_FOUND, "EPUB no encontrado.");
    };
    match read_epub_raster_asset(&canonical_epub, zip_path) {
        Ok((bytes, mime)) => {
            let len = bytes.len();
            let body = if *method == Method::HEAD {
                Vec::new()
            } else {
                bytes
            };
            response_builder(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime)
                .header(header::CONTENT_LENGTH, len.to_string())
                .header(header::CACHE_CONTROL, "private, max-age=3600")
                .body(body)
                .unwrap_or_else(|_| Response::new(Vec::new()))
        }
        Err(_) => empty_error_response(
            StatusCode::NOT_FOUND,
            "Recurso raster de EPUB no disponible.",
        ),
    }
}

pub fn handle_book_protocol_request(
    app: &tauri::AppHandle,
    request: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let method = request.method();
    if *method == Method::OPTIONS {
        return response_builder(StatusCode::NO_CONTENT)
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }
    if *method != Method::GET && *method != Method::HEAD {
        return empty_error_response(StatusCode::METHOD_NOT_ALLOWED, "Método no permitido.");
    }

    let Ok(decoded) = percent_decode_path(request.uri().path()) else {
        return empty_error_response(StatusCode::BAD_REQUEST, "Ruta de protocolo inválida.");
    };

    let Ok(app_data) = app.path().app_data_dir() else {
        return empty_error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Directorio de datos no disponible.",
        );
    };
    let books_dir = app_data.join("books");

    if decoded.starts_with("books/") {
        let range_header = request
            .headers()
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok());
        return serve_pdf_from_books_dir(&books_dir, &decoded, method, range_header);
    }

    if let Some(rest) = decoded.strip_prefix("epub/") {
        if let Some((stem, asset_path)) = rest.split_once("/asset/") {
            return serve_epub_asset_from_books_dir(&books_dir, stem, asset_path, method);
        }
    }

    empty_error_response(StatusCode::NOT_FOUND, "Ruta de recurso no encontrada.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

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
    }

    #[test]
    fn serves_partial_and_full_pdf_responses() {
        let root = TempDirGuard::new("pdf_range");
        let books_dir = root.0.join("books");
        fs::create_dir_all(&books_dir).unwrap();
        let payload = b"%PDF-1.7\n0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
        fs::write(books_dir.join("sample-id.pdf"), payload).unwrap();

        let full = serve_pdf_from_books_dir(&books_dir, "books/sample-id.pdf", &Method::GET, None);
        assert_eq!(full.status(), StatusCode::OK);
        assert_eq!(full.body().as_slice(), payload);
        assert_eq!(full.headers().get(header::ACCEPT_RANGES).unwrap(), "bytes");

        let part = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            Some("bytes=9-18"),
        );
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(part.body().as_slice(), b"0123456789");
        assert_eq!(
            part.headers().get(header::CONTENT_RANGE).unwrap(),
            &format!("bytes 9-18/{}", payload.len())
        );

        let head = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::HEAD,
            Some("bytes=0-4"),
        );
        assert_eq!(head.status(), StatusCode::PARTIAL_CONTENT);
        assert!(head.body().is_empty());
        assert_eq!(head.headers().get(header::CONTENT_LENGTH).unwrap(), "5");

        let bad = serve_pdf_from_books_dir(
            &books_dir,
            "books/sample-id.pdf",
            &Method::GET,
            Some("bytes=9999-"),
        );
        assert_eq!(bad.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        let missing_traversal =
            serve_pdf_from_books_dir(&books_dir, "books/../library.db", &Method::GET, None);
        assert_eq!(missing_traversal.status(), StatusCode::NOT_FOUND);
    }
}
