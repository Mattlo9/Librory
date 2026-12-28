use crate::db::{repos, DbState};
use crate::services::storage::{restrict_dir_permissions, restrict_file_permissions, retry_fs_op};
use crate::validation::{
    ensure_not_symlink, reject_unsafe_os_path, validate_epub_magic, validate_item_id,
    validate_pdf_magic,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

const IO_BUFFER_SIZE: usize = 256 * 1024;
const MAX_IMPORT_FILE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_APPROVED_PATHS: usize = 1000;
const MAX_IMPORT_BATCH_HASHES: usize = 2_000;

fn validate_batch_hashes_len(batch_hashes: Option<&[String]>) -> Result<(), String> {
    if batch_hashes.is_some_and(|hashes| hashes.len() > MAX_IMPORT_BATCH_HASHES) {
        return Err("El lote de importación supera el límite máximo permitido.".to_string());
    }
    Ok(())
}

#[derive(Default)]
struct BoundedPathSet {
    next_seq: u64,
    entries: HashMap<PathBuf, u64>,
    order: VecDeque<(u64, PathBuf)>,
}

impl BoundedPathSet {
    fn insert(&mut self, path: PathBuf, cap: usize) {
        if cap == 0 || self.entries.contains_key(&path) {
            return;
        }
        while self.entries.len() >= cap {
            let Some((seq, oldest)) = self.order.pop_front() else {
                break;
            };
            if self.entries.get(&oldest).copied() == Some(seq) {
                self.entries.remove(&oldest);
            }
        }
        self.next_seq = self.next_seq.wrapping_add(1);
        let seq = self.next_seq;
        self.entries.insert(path.clone(), seq);
        self.order.push_back((seq, path));
    }

    fn remove(&mut self, path: &Path) -> bool {
        if self.entries.remove(path).is_some() {
            let compact_threshold = self.entries.len().saturating_mul(2).max(64);
            if self.order.len() > compact_threshold {
                let entries = &self.entries;
                self.order
                    .retain(|(seq, candidate)| entries.get(candidate).copied() == Some(*seq));
            }
            true
        } else {
            false
        }
    }

    fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }
}

#[derive(Default)]
struct ApprovedImportPathsInner {
    canonical: BoundedPathSet,
    dropped: BoundedPathSet,
    dropped_covers: BoundedPathSet,
}

#[derive(Default, Clone)]
pub struct ApprovedImportPaths {
    inner: Arc<Mutex<ApprovedImportPathsInner>>,
}

impl ApprovedImportPaths {
    pub fn approve_dropped_paths<I: IntoIterator<Item = PathBuf>>(&self, incoming: I) {
        let mut accepted_books = Vec::new();
        let mut accepted_covers = Vec::new();
        for path in incoming {
            if reject_unsafe_os_path(&path).is_err() {
                continue;
            }
            if detect_supported_format(&path).is_ok() {
                accepted_books.push(path);
            } else if detect_supported_cover_image_ext(&path) {
                accepted_covers.push(path);
            }
        }
        if accepted_books.is_empty() && accepted_covers.is_empty() {
            return;
        }
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        for path in accepted_books {
            guard.dropped.insert(path, MAX_APPROVED_PATHS);
        }
        for path in accepted_covers {
            guard.dropped_covers.insert(path, MAX_APPROVED_PATHS);
        }
    }

    pub fn consume_dropped_cover(&self, raw_path: &Path) -> Result<PathBuf, String> {
        let was_dropped = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "Error interno al verificar permisos de imagen.".to_string())?;
            guard.dropped_covers.remove(raw_path)
        };
        if !was_dropped {
            return Err(
                "Solo se pueden usar imágenes seleccionadas o arrastradas explícitamente por el usuario."
                    .to_string(),
            );
        }
        ensure_not_symlink(raw_path)?;
        let canonical = fs::canonicalize(raw_path)
            .map_err(|_| "No se pudo acceder a la imagen arrastrada.".to_string())?;
        ensure_not_symlink(&canonical)?;
        reject_unsafe_os_path(&canonical)?;
        Ok(canonical)
    }

    pub fn approve_canonical_paths<I: IntoIterator<Item = PathBuf>>(&self, incoming: I) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        for canonical in incoming {
            guard.canonical.insert(canonical, MAX_APPROVED_PATHS);
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn approve_paths<I: IntoIterator<Item = PathBuf>>(&self, incoming: I) {
        let mut canonical_batch = Vec::new();
        for path in incoming {
            if reject_unsafe_os_path(&path).is_err() {
                continue;
            }
            if detect_supported_format(&path).is_err() {
                continue;
            }
            if ensure_not_symlink(&path).is_err() {
                continue;
            }
            if let Ok(canonical) = fs::canonicalize(&path) {
                canonical_batch.push(canonical);
            }
        }
        if !canonical_batch.is_empty() {
            self.approve_canonical_paths(canonical_batch);
        }
    }

    fn consume_if_approved(&self, raw_path: &Path) -> Result<PathBuf, String> {
        let (was_dropped, has_canonical) = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "Error interno al verificar permisos de importación.".to_string())?;
            let dropped = guard.dropped.remove(raw_path);
            let canonical_present = !guard.canonical.is_empty();
            (dropped, canonical_present)
        };

        if was_dropped {
            ensure_not_symlink(raw_path)?;
            let canonical = fs::canonicalize(raw_path)
                .map_err(|_| "No se pudo acceder al archivo seleccionado.".to_string())?;
            ensure_not_symlink(&canonical)?;
            reject_unsafe_os_path(&canonical)?;
            return Ok(canonical);
        }

        if !has_canonical {
            return Err(
                "Solo se pueden importar archivos seleccionados explícitamente por el usuario."
                    .to_string(),
            );
        }

        ensure_not_symlink(raw_path)?;
        let canonical = fs::canonicalize(raw_path)
            .map_err(|_| "No se pudo acceder al archivo seleccionado.".to_string())?;
        ensure_not_symlink(&canonical)?;
        reject_unsafe_os_path(&canonical)?;

        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Error interno al verificar permisos de importación.".to_string())?;
        if guard.canonical.remove(&canonical) {
            Ok(canonical)
        } else {
            Err(
                "Solo se pueden importar archivos seleccionados explícitamente por el usuario."
                    .to_string(),
            )
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ImportedFileReport {
    pub status: String,
    pub item_id: String,
    pub file_path: String,
    pub file_format: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub file_size: u64,
    pub file_hash: String,
    pub original_filename: String,
}

pub fn detect_supported_cover_image_ext(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase);
    matches!(ext.as_deref(), Some("png" | "jpg" | "jpeg" | "webp"))
}

pub async fn pick_cover_image_bytes_service(app: tauri::AppHandle) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(selected) = app
            .dialog()
            .file()
            .set_title("Seleccionar imagen de portada")
            .add_filter("Imágenes (PNG, JPG, WebP)", &["png", "jpg", "jpeg", "webp"])
            .blocking_pick_file()
        else {
            return Ok(Vec::new());
        };
        let path_buf = selected
            .into_path()
            .map_err(|_| "No se pudo resolver la ruta de la imagen seleccionada.".to_string())?;
        reject_unsafe_os_path(&path_buf)?;
        if !detect_supported_cover_image_ext(&path_buf) {
            return Err("Formato de imagen no soportado. Usa PNG, JPG o WebP.".to_string());
        }
        ensure_not_symlink(&path_buf)?;
        let canonical = fs::canonicalize(&path_buf)
            .map_err(|_| "No se pudo acceder a la imagen seleccionada.".to_string())?;
        crate::services::storage::read_validated_user_cover_image(&canonical)
    })
    .await
    .map_err(|_| "No se pudo abrir el selector de imágenes.".to_string())?
}

pub fn detect_supported_format(path: &Path) -> Result<&'static str, String> {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase);

    match ext.as_deref() {
        Some("pdf") => Ok("pdf"),
        Some("epub") => Ok("epub"),
        _ => Err("Formato no soportado. Solo se admiten archivos PDF o EPUB.".to_string()),
    }
}

fn stream_validate_and_hash_to_file(
    source_path: &Path,
    format: &str,
    temp_dest: &Path,
) -> Result<(File, String, u64), String> {
    ensure_not_symlink(source_path)?;

    let mut source_file =
        File::open(source_path).map_err(|_| "No se pudo abrir el archivo origen.".to_string())?;
    let meta = source_file
        .metadata()
        .map_err(|_| "No se pudo inspeccionar el archivo origen.".to_string())?;
    if !meta.is_file() {
        return Err("La ruta seleccionada no corresponde a un archivo regular.".to_string());
    }
    if meta.len() == 0 {
        return Err("El archivo seleccionado está vacío.".to_string());
    }
    if meta.len() > MAX_IMPORT_FILE_BYTES {
        return Err("El archivo supera el tamaño máximo permitido de 256 MB.".to_string());
    }

    let mut dest_file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temp_dest)
        .map_err(|_| "No se pudo crear el archivo destino en la biblioteca local.".to_string())?;

    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; IO_BUFFER_SIZE];
    let mut header_probe = Vec::with_capacity(1024);
    let mut header_checked = false;
    let mut total_size: u64 = 0;

    loop {
        let bytes_read = match source_file.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => n,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err("Error leyendo el archivo origen.".to_string()),
        };

        total_size = total_size
            .checked_add(bytes_read as u64)
            .ok_or_else(|| "El tamaño del archivo supera el límite soportado.".to_string())?;
        if total_size > MAX_IMPORT_FILE_BYTES {
            return Err("El archivo supera el tamaño máximo permitido de 256 MB.".to_string());
        }

        let chunk = &buffer[..bytes_read];
        if !header_checked {
            let needed = 1024usize.saturating_sub(header_probe.len());
            let take = needed.min(chunk.len());
            header_probe.extend_from_slice(&chunk[..take]);
            if header_probe.len() >= 1024 {
                check_magic_header(&header_probe, format)?;
                header_checked = true;
            }
        }

        hasher.update(chunk);
        dest_file
            .write_all(chunk)
            .map_err(|_| "Error escribiendo el archivo en la biblioteca local.".to_string())?;
    }

    if total_size == 0 {
        return Err("El archivo seleccionado está vacío.".to_string());
    }
    if !header_checked {
        check_magic_header(&header_probe, format)?;
    }

    let hash_hex = hex::encode(hasher.finalize());
    Ok((dest_file, hash_hex, total_size))
}

fn check_magic_header(header: &[u8], format: &str) -> Result<(), String> {
    let valid = match format {
        "pdf" => validate_pdf_magic(header),
        "epub" => validate_epub_magic(header),
        _ => false,
    };
    if valid {
        Ok(())
    } else {
        Err(format!(
            "El contenido del archivo no corresponde a un documento {} válido.",
            format.to_ascii_uppercase()
        ))
    }
}

pub async fn pick_importable_files_service(
    app: tauri::AppHandle,
    approved: &ApprovedImportPaths,
) -> Result<Vec<String>, String> {
    let (resolved, canonical_bufs) = tauri::async_runtime::spawn_blocking(move || {
        let Some(files) = app
            .dialog()
            .file()
            .set_title("Importar libros y documentos")
            .add_filter("Documentos (PDF, EPUB)", &["pdf", "epub"])
            .blocking_pick_files()
        else {
            return (Vec::new(), Vec::new());
        };

        let mut resolved = Vec::with_capacity(files.len());
        let mut canonical_bufs = Vec::with_capacity(files.len());
        for file_path in files {
            if let Ok(path_buf) = file_path.into_path() {
                if reject_unsafe_os_path(&path_buf).is_ok()
                    && detect_supported_format(&path_buf).is_ok()
                    && ensure_not_symlink(&path_buf).is_ok()
                {
                    if let Ok(canonical) = fs::canonicalize(&path_buf) {
                        if ensure_not_symlink(&canonical).is_ok()
                            && reject_unsafe_os_path(&canonical).is_ok()
                        {
                            resolved.push(path_buf.to_string_lossy().to_string());
                            canonical_bufs.push(canonical);
                        }
                    }
                }
            }
        }
        (resolved, canonical_bufs)
    })
    .await
    .map_err(|_| "No se pudo abrir el selector de archivos.".to_string())?;

    if !canonical_bufs.is_empty() {
        approved.approve_canonical_paths(canonical_bufs);
    }
    Ok(resolved)
}

pub async fn import_book_file_service(
    app: tauri::AppHandle,
    approved: ApprovedImportPaths,
    db: DbState,
    source_path: String,
    item_id: String,
    batch_hashes: Option<Vec<String>>,
) -> Result<ImportedFileReport, String> {
    validate_item_id(&item_id)?;
    validate_batch_hashes_len(batch_hashes.as_deref())?;

    let raw_source = PathBuf::from(&source_path);
    reject_unsafe_os_path(&raw_source)?;
    let format = detect_supported_format(&raw_source)?;

    tauri::async_runtime::spawn_blocking(move || {
        let canonical_source = approved.consume_if_approved(&raw_source)?;

        let original_filename = canonical_source
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("documento")
            .to_string();

        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
        let books_dir = app_data.join("books");
        fs::create_dir_all(&books_dir)
            .map_err(|_| "No se pudo crear la carpeta local de libros.".to_string())?;
        restrict_dir_permissions(&books_dir);

        let target_filename = format!("{item_id}.{format}");
        let target_path = books_dir.join(&target_filename);
        if target_path.exists() {
            return Err("Ya existe un recurso con el mismo identificador.".to_string());
        }
        ensure_not_symlink(&target_path)?;

        let temp_path = books_dir.join(format!(
            ".import_{}_{}.{format}",
            item_id,
            uuid::Uuid::new_v4()
        ));
        let stream_result = stream_validate_and_hash_to_file(&canonical_source, format, &temp_path);

        let (dest_file, file_hash, file_size) = match stream_result {
            Ok(triple) => triple,
            Err(err) => {
                let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                return Err(err);
            }
        };

        let in_batch = batch_hashes
            .as_ref()
            .is_some_and(|hashes| hashes.iter().any(|h| h == &file_hash));
        let is_duplicate = if in_batch {
            true
        } else {
            match db.with_read(|conn| repos::items::has_file_hash(conn, &file_hash)) {
                Ok(exists) => exists,
                Err(err) => {
                    drop(dest_file);
                    let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                    return Err(err.message);
                }
            }
        };

        if is_duplicate {
            drop(dest_file);
            let _ = retry_fs_op(|| fs::remove_file(&temp_path));
            return Ok(ImportedFileReport {
                status: "duplicate".to_string(),
                item_id,
                file_path: String::new(),
                file_format: format.to_string(),
                file_size,
                file_hash,
                original_filename,
            });
        }

        if dest_file.sync_all().is_err() {
            drop(dest_file);
            let _ = retry_fs_op(|| fs::remove_file(&temp_path));
            return Err("No se pudo confirmar la escritura del archivo importado.".to_string());
        }
        drop(dest_file);

        if format == "epub" {
            if let Err(err) = crate::services::epub::validate_epub_archive_structure(&temp_path) {
                let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                return Err(err.message);
            }
        }

        restrict_file_permissions(&temp_path);

        let publish_result = match fs::hard_link(&temp_path, &target_path) {
            Ok(()) => {
                let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                Ok(())
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                Err("Ya existe un recurso con el mismo identificador.".to_string())
            }
            Err(_) => {
                if let Err(e) = ensure_not_symlink(&target_path) {
                    let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                    Err(e)
                } else if target_path.exists() {
                    let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                    Err("Ya existe un recurso con el mismo identificador.".to_string())
                } else if retry_fs_op(|| fs::rename(&temp_path, &target_path)).is_err() {
                    let _ = retry_fs_op(|| fs::remove_file(&temp_path));
                    Err("No se pudo finalizar la importación del archivo.".to_string())
                } else {
                    Ok(())
                }
            }
        };
        publish_result?;

        Ok(ImportedFileReport {
            status: "imported".to_string(),
            item_id,
            file_path: format!("books/{target_filename}"),
            file_format: format.to_string(),
            file_size,
            file_hash,
            original_filename,
        })
    })
    .await
    .map_err(|_| "Error interno durante la importación.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_safe_item_ids_and_rejects_reserved_names() {
        assert!(validate_item_id("550e8400-e29b-41d4-a716-446655440000").is_ok());
        assert!(validate_item_id("item_123").is_ok());
        assert!(validate_item_id("").is_err());
        assert!(validate_item_id("../escape").is_err());
        assert!(validate_item_id("bad/path").is_err());
        assert!(validate_item_id("bad\\path").is_err());
        assert!(validate_item_id("CON").is_err());
        assert!(validate_item_id("nul").is_err());
    }

    #[test]
    fn detects_only_pdf_and_epub() {
        assert_eq!(
            detect_supported_format(Path::new("book.pdf")).unwrap(),
            "pdf"
        );
        assert_eq!(
            detect_supported_format(Path::new("BOOK.PDF")).unwrap(),
            "pdf"
        );
        assert_eq!(
            detect_supported_format(Path::new("novel.epub")).unwrap(),
            "epub"
        );
        assert!(detect_supported_format(Path::new("notes.txt")).is_err());
        assert!(detect_supported_format(Path::new("no_extension")).is_err());
    }

    #[test]
    fn streams_hashes_and_rejects_spoofed_magic_bytes() {
        let dir =
            std::env::temp_dir().join(format!("librory_import_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let valid_pdf = dir.join("valid.pdf");
        let spoofed_pdf = dir.join("spoofed.pdf");
        let dest_ok = dir.join("out_ok.pdf");
        let dest_bad = dir.join("out_bad.pdf");

        fs::write(&valid_pdf, b"%PDF-1.7\nlibrory-local-first").unwrap();
        fs::write(&spoofed_pdf, b"MZ\x90\x00not-a-pdf").unwrap();

        let (dest_file, hash, size) =
            stream_validate_and_hash_to_file(&valid_pdf, "pdf", &dest_ok).unwrap();
        dest_file.sync_all().unwrap();
        drop(dest_file);
        assert_eq!(size, 28);
        assert_eq!(hash.len(), 64);
        assert_eq!(
            fs::read(&dest_ok).unwrap(),
            b"%PDF-1.7\nlibrory-local-first"
        );

        let err = stream_validate_and_hash_to_file(&spoofed_pdf, "pdf", &dest_bad);
        assert!(err.is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enforces_approved_import_allowlist() {
        let dir =
            std::env::temp_dir().join(format!("librory_allowlist_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("doc.pdf");
        fs::write(&file, b"%PDF-1.4\n").unwrap();

        let state = ApprovedImportPaths::default();
        assert!(state.consume_if_approved(&file).is_err());

        state.approve_paths([file.clone()]);
        assert!(reject_unsafe_os_path(&file).is_ok());
        assert!(state.consume_if_approved(&file).is_ok());
        assert!(state.consume_if_approved(&file).is_err());

        state.approve_dropped_paths([file.clone()]);
        assert!(state.consume_if_approved(&file).is_ok());
        assert!(state.consume_if_approved(&file).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bounded_path_set_evicts_fifo_without_wiping_recent_entries() {
        let mut set = BoundedPathSet::default();
        set.insert(PathBuf::from("a.pdf"), 3);
        set.insert(PathBuf::from("b.pdf"), 3);
        set.insert(PathBuf::from("c.pdf"), 3);
        assert!(set.remove(Path::new("a.pdf")));
        set.insert(PathBuf::from("a.pdf"), 3);
        set.insert(PathBuf::from("d.pdf"), 3);
        assert_eq!(set.len(), 3);
        assert!(!set.remove(Path::new("b.pdf")));
        assert!(set.remove(Path::new("a.pdf")));
        assert!(set.remove(Path::new("c.pdf")));
        assert!(set.remove(Path::new("d.pdf")));
        assert!(set.is_empty());
    }

    #[test]
    fn enforces_batch_hashes_limit() {
        let ok = vec!["a".repeat(64); MAX_IMPORT_BATCH_HASHES];
        assert!(validate_batch_hashes_len(Some(&ok)).is_ok());
        assert!(validate_batch_hashes_len(None).is_ok());

        let too_large = vec!["a".repeat(64); MAX_IMPORT_BATCH_HASHES + 1];
        assert!(validate_batch_hashes_len(Some(&too_large)).is_err());
    }
}
