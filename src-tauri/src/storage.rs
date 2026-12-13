use crate::validation::{
    ensure_not_symlink, ensure_within_dir, strip_windows_verbatim_prefix,
    validate_book_relative_path, validate_cover_relative_path, validate_epub_magic,
    validate_external_http_url, validate_item_id, validate_pdf_magic, validate_webp_magic,
};
use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

pub const MAX_BOOK_READ_BYTES: u64 = 256 * 1024 * 1024; // 256 MiB
pub const MAX_COVER_WRITE_BYTES: usize = 5 * 1024 * 1024; // 5 MiB

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageDiagnostics {
    pub app_data_path: String,
    pub books_path: String,
    pub covers_path: String,
    pub db_expected_path: String,
    pub books_ready: bool,
    pub covers_ready: bool,
}

#[cfg(unix)]
pub fn restrict_dir_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
}

#[cfg(not(unix))]
pub fn restrict_dir_permissions(_path: &Path) {}

#[cfg(unix)]
pub fn restrict_file_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
pub fn restrict_file_permissions(_path: &Path) {}

pub fn ensure_local_storage_dirs(
    app_data: &Path,
    app_config: &Path,
) -> Result<(PathBuf, PathBuf), String> {
    fs::create_dir_all(app_data)
        .map_err(|_| "No se pudo crear la carpeta local de datos.".to_string())?;
    restrict_dir_permissions(app_data);

    let books_dir = app_data.join("books");
    fs::create_dir_all(&books_dir)
        .map_err(|_| "No se pudo crear la carpeta local de libros.".to_string())?;
    restrict_dir_permissions(&books_dir);

    let covers_dir = app_data.join("covers");
    fs::create_dir_all(&covers_dir)
        .map_err(|_| "No se pudo crear la carpeta local de portadas.".to_string())?;
    restrict_dir_permissions(&covers_dir);

    fs::create_dir_all(app_config)
        .map_err(|_| "No se pudo crear la carpeta local de configuración.".to_string())?;
    restrict_dir_permissions(app_config);

    Ok((books_dir, covers_dir))
}

pub fn ensure_local_storage(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let app_data = app.path().app_data_dir()?;
    let app_config = app.path().app_config_dir()?;
    ensure_local_storage_dirs(&app_data, &app_config)?;
    Ok(())
}

#[tauri::command]
pub async fn ensure_storage_directories(
    app: tauri::AppHandle,
) -> Result<StorageDiagnostics, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio de datos local.".to_string())?;
        let app_config = app
            .path()
            .app_config_dir()
            .map_err(|_| "No se pudo resolver el directorio de configuración local.".to_string())?;

        let (books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config)?;

        Ok(StorageDiagnostics {
            app_data_path: app_data.to_string_lossy().to_string(),
            books_path: books_dir.to_string_lossy().to_string(),
            covers_path: covers_dir.to_string_lossy().to_string(),
            db_expected_path: app_config.join("library.db").to_string_lossy().to_string(),
            books_ready: books_dir.is_dir(),
            covers_ready: covers_dir.is_dir(),
        })
    })
    .await
    .map_err(|_| "Error interno al verificar almacenamiento local.".to_string())?
}

fn read_book_file_from_dir(books_dir: &Path, relative_path: &str) -> Result<Vec<u8>, String> {
    let (stem, ext) = validate_book_relative_path(relative_path)?;
    let candidate = books_dir.join(format!("{stem}.{ext}"));

    ensure_not_symlink(&candidate)?;
    let canonical = ensure_within_dir(books_dir, &candidate)?;
    let meta = fs::symlink_metadata(&canonical)
        .map_err(|_| "No se pudo acceder al libro local.".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("El recurso solicitado no es un archivo regular válido.".to_string());
    }
    if meta.len() > MAX_BOOK_READ_BYTES {
        return Err(
            "El archivo supera el límite máximo permitido para lectura integrada (256 MB)."
                .to_string(),
        );
    }

    let file =
        File::open(&canonical).map_err(|_| "No se pudo abrir el libro local.".to_string())?;
    let file_meta = file
        .metadata()
        .map_err(|_| "No se pudo inspeccionar el libro local.".to_string())?;
    if !file_meta.is_file() {
        return Err("El recurso solicitado no es un archivo regular válido.".to_string());
    }
    let file_len = file_meta.len();
    if file_len > MAX_BOOK_READ_BYTES {
        return Err(
            "El archivo supera el límite máximo permitido para lectura integrada (256 MB)."
                .to_string(),
        );
    }

    // Reserve `file_len + 1` bytes so `read_to_end` observes EOF without doubling capacity.
    let mut bytes = Vec::with_capacity((file_len as usize).saturating_add(1));
    file.take(MAX_BOOK_READ_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Error leyendo el archivo local.".to_string())?;
    if bytes.len() as u64 > MAX_BOOK_READ_BYTES {
        return Err("El archivo supera el límite máximo permitido (256 MB).".to_string());
    }

    Ok(bytes)
}

/// Reads a validated local book file (`books/<id>.(pdf|epub)`) and returns raw binary bytes.
#[tauri::command]
pub async fn read_book_file(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
        let books_dir = app_data.join("books");
        let bytes = read_book_file_from_dir(&books_dir, &relative_path)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|_| "Error interno al leer el libro local.".to_string())?
}

fn validate_cover_payload(item_id: &str, bytes: &[u8]) -> Result<(), String> {
    validate_item_id(item_id)?;
    if bytes.is_empty() || bytes.len() > MAX_COVER_WRITE_BYTES {
        return Err("La portada excede el tamaño máximo permitido (5 MB).".to_string());
    }
    if !validate_webp_magic(bytes) {
        return Err("La portada debe tener formato WebP válido.".to_string());
    }
    Ok(())
}

fn write_cover_webp_in_dir(
    covers_dir: &Path,
    item_id: &str,
    bytes: &[u8],
) -> Result<String, String> {
    validate_cover_payload(item_id, bytes)?;
    fs::create_dir_all(covers_dir)
        .map_err(|_| "No se pudo crear la carpeta de portadas.".to_string())?;
    restrict_dir_permissions(covers_dir);

    let target = covers_dir.join(format!("{item_id}.webp"));
    ensure_not_symlink(&target)?;

    let tmp_name = format!(".tmp_{}_{}.webp", item_id, uuid::Uuid::new_v4());
    let tmp_path = covers_dir.join(tmp_name);
    let write_result = (|| -> Result<(), String> {
        let mut tmp_file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|_| "No se pudo crear el archivo temporal de portada.".to_string())?;
        tmp_file
            .write_all(bytes)
            .map_err(|_| "No se pudo escribir la portada.".to_string())?;
        tmp_file
            .sync_all()
            .map_err(|_| "No se pudo sincronizar la portada en disco.".to_string())?;
        drop(tmp_file);
        restrict_file_permissions(&tmp_path);

        ensure_not_symlink(&target)?;
        fs::rename(&tmp_path, &target)
            .map_err(|_| "No se pudo guardar la portada en la biblioteca.".to_string())?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_result?;

    Ok(format!("covers/{item_id}.webp"))
}

/// Validates and stores a WebP cover image under `covers/<item_id>.webp` from a raw binary IPC body.
#[tauri::command]
pub async fn write_cover_webp(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let item_id = request
        .headers()
        .get("x-item-id")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .ok_or_else(|| "Falta el identificador de portada (x-item-id).".to_string())?
        .to_string();

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => {
            validate_cover_payload(&item_id, raw)?;
            raw.clone()
        }
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("La portada debe enviarse como bytes WebP sin codificar.".to_string());
        }
    };

    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
        let covers_dir = app_data.join("covers");
        write_cover_webp_in_dir(&covers_dir, &item_id, &bytes)
    })
    .await
    .map_err(|_| "Error interno al guardar la portada.".to_string())?
}

fn remove_stored_file_in_dir(app_data: &Path, relative_path: &str) -> Result<(), String> {
    let (subdir, filename) = if let Ok((stem, ext)) = validate_book_relative_path(relative_path) {
        (app_data.join("books"), format!("{stem}.{ext}"))
    } else if let Ok(stem) = validate_cover_relative_path(relative_path) {
        (app_data.join("covers"), format!("{stem}.webp"))
    } else {
        return Err("Ruta de almacenamiento no autorizada para eliminación.".to_string());
    };

    let candidate = subdir.join(filename);
    if !candidate.exists() {
        return Ok(());
    }
    ensure_not_symlink(&candidate)?;
    let canonical = ensure_within_dir(&subdir, &candidate)?;
    let _ = fs::remove_file(canonical);
    Ok(())
}

/// Removes a validated file strictly inside `books/` or `covers/`.
#[tauri::command]
pub async fn remove_stored_file(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
        remove_stored_file_in_dir(&app_data, &relative_path)
    })
    .await
    .map_err(|_| "Error interno al eliminar el archivo local.".to_string())?
}

fn validate_stored_book_for_open(books_dir: &Path, relative_path: &str) -> Result<PathBuf, String> {
    let (stem, ext) = validate_book_relative_path(relative_path)?;
    let candidate = books_dir.join(format!("{stem}.{ext}"));

    ensure_not_symlink(&candidate)?;
    let canonical = ensure_within_dir(books_dir, &candidate)?;
    let meta = fs::symlink_metadata(&canonical)
        .map_err(|_| "No se encontró el archivo del libro.".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("La ruta del libro no corresponde a un archivo válido.".to_string());
    }

    // Re-verify magic bytes before delegating to OS shell handler (defense-in-depth against RCE).
    let mut header = [0u8; 1024];
    let mut file =
        File::open(&canonical).map_err(|_| "No se pudo leer el archivo del libro.".to_string())?;
    let mut n = 0usize;
    while n < header.len() {
        match file.read(&mut header[n..]) {
            Ok(0) => break,
            Ok(read_bytes) => n += read_bytes,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err("No se pudo validar el archivo del libro.".to_string()),
        }
    }
    let valid_magic = match ext {
        "pdf" => validate_pdf_magic(&header[..n]),
        "epub" => validate_epub_magic(&header[..n]),
        _ => false,
    };
    if !valid_magic {
        return Err(
            "El archivo almacenado no coincide con la firma de formato esperada.".to_string(),
        );
    }

    Ok(canonical)
}

/// Opens a validated local PDF or EPUB in the OS default viewer after re-checking magic bytes.
#[tauri::command]
pub async fn open_stored_book(app: tauri::AppHandle, relative_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
        let books_dir = app_data.join("books");
        let canonical = validate_stored_book_for_open(&books_dir, &relative_path)?;
        let open_target = strip_windows_verbatim_prefix(&canonical);

        app.opener()
            .open_path(open_target.as_str(), None::<&str>)
            .map_err(|_| "No se pudo abrir el libro en la aplicación externa.".to_string())
    })
    .await
    .map_err(|_| "Error interno al abrir el libro externamente.".to_string())?
}

/// Reveals a validated local PDF or EPUB file in the system file explorer.
#[tauri::command]
pub async fn reveal_stored_book(
    app: tauri::AppHandle,
    relative_path: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (stem, ext) = validate_book_relative_path(&relative_path)?;
        let app_data = app
            .path()
            .app_data_dir()
            .map_err(|_| "No se pudo resolver el directorio local.".to_string())?;
        let books_dir = app_data.join("books");
        let candidate = books_dir.join(format!("{stem}.{ext}"));

        ensure_not_symlink(&candidate)?;
        let canonical = ensure_within_dir(&books_dir, &candidate)?;
        let reveal_target = strip_windows_verbatim_prefix(&canonical);

        app.opener()
            .reveal_item_in_dir(reveal_target)
            .map_err(|_| "No se pudo mostrar el archivo en el explorador.".to_string())
    })
    .await
    .map_err(|_| "Error interno al revelar el archivo.".to_string())?
}

/// Opens a validated external `http://` or `https://` URL in the OS default browser.
#[tauri::command]
pub async fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let parsed = validate_external_http_url(&url)?;
    let target_url = parsed.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        app.opener()
            .open_url(target_url.as_str(), None::<&str>)
            .map_err(|_| "No se pudo abrir el enlace en el navegador.".to_string())
    })
    .await
    .map_err(|_| "Error interno al abrir el enlace en el navegador.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempTestDir(PathBuf);

    impl TempTestDir {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "librory_storage_test_{}_{}",
                label,
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&dir).expect("create temp test dir");
            Self(dir)
        }
    }

    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn initializes_storage_directories_and_writes_reads_removes_files() {
        let root = TempTestDir::new("rw");
        let app_data = root.0.join("data");
        let app_config = root.0.join("config");
        let (books_dir, covers_dir) = ensure_local_storage_dirs(&app_data, &app_config).unwrap();
        assert!(books_dir.is_dir());
        assert!(covers_dir.is_dir());
        assert!(app_config.is_dir());

        // Atomic WebP cover write + overwrite + magic/id/size guards
        let webp_payload = b"RIFF\x24\x00\x00\x00WEBPVP8 \x00\x00";
        let rel_cover = write_cover_webp_in_dir(&covers_dir, "item-1", webp_payload).unwrap();
        assert_eq!(rel_cover, "covers/item-1.webp");
        assert_eq!(
            fs::read(covers_dir.join("item-1.webp")).unwrap(),
            webp_payload
        );
        assert!(write_cover_webp_in_dir(&covers_dir, "item-1", b"not-webp").is_err());
        assert!(write_cover_webp_in_dir(&covers_dir, "CON", webp_payload).is_err());
        assert!(write_cover_webp_in_dir(&covers_dir, "item-1", &[]).is_err());

        // Valid book read + magic check for external open + traversal rejection
        let pdf_bytes = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n";
        fs::write(books_dir.join("book-1.pdf"), pdf_bytes).unwrap();
        assert_eq!(
            read_book_file_from_dir(&books_dir, "books/book-1.pdf").unwrap(),
            pdf_bytes
        );
        assert!(validate_stored_book_for_open(&books_dir, "books/book-1.pdf").is_ok());

        // Spoofed executable disguised as .pdf must be blocked before external open
        fs::write(books_dir.join("evil-1.pdf"), b"MZ\x90\x00not-really-pdf").unwrap();
        assert!(validate_stored_book_for_open(&books_dir, "books/evil-1.pdf").is_err());

        assert!(read_book_file_from_dir(&books_dir, "books/../library.db").is_err());

        // Valid removals + idempotent non-existent removal + unauthorized path rejection
        remove_stored_file_in_dir(&app_data, "books/book-1.pdf").unwrap();
        assert!(!books_dir.join("book-1.pdf").exists());
        remove_stored_file_in_dir(&app_data, "covers/item-1.webp").unwrap();
        assert!(!covers_dir.join("item-1.webp").exists());
        remove_stored_file_in_dir(&app_data, "covers/nonexistent.webp").unwrap();
        assert!(remove_stored_file_in_dir(&app_data, "library.db").is_err());
    }
}
