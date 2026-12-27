import { convertFileSrc } from '@tauri-apps/api/core';
import { appDataDir, sep } from '@tauri-apps/api/path';
import {
  invokeBinaryRead,
  invokeBinaryWrite,
  invokeCommand,
  isTauriRuntime,
} from '@/ipc/client';
import {
  isSafeAssetUrl,
  isSafeBookProtocolUrl,
  isSafeHttpUrl,
  isSafeItemId,
  isSafeStoredBookPath,
  isSafeStoredCoverPath,
} from '@/lib/validation';
import type {
  AnkiExportReport,
  BackupInspectReport,
  BackupReport,
  EpubBookManifest,
  EpubChapterPayload,
  EpubMetadataReport,
  FetchedWebPage,
  FullBackupReport,
  GcReport,
  RestoreReport,
  RustImportReport,
  SavedWebArticleEpubReport,
  SaveWebArticleEpubInput,
  StorageDiagnostics,
  StorageUsageReport,
  VaultExportResult,
} from '@/types/domain';

export const BOOKS_DIR = 'books';
export const COVERS_DIR = 'covers';
export const DB_FILENAME = 'library.db';

export type { RustImportReport };

let appDataDirPromise: Promise<string> | null = null;

/**
 * Resolves and caches Tauri's `appDataDir` once per application session.
 */
export function getAppDataDir(): Promise<string> {
  if (!appDataDirPromise) {
    appDataDirPromise = appDataDir().catch((error: unknown) => {
      appDataDirPromise = null;
      throw error;
    });
  }
  return appDataDirPromise;
}

function getPlatformSeparator(root: string): string {
  try {
    const nativeSep = sep();
    if (nativeSep) return nativeSep;
  } catch {
    // Fallback outside Tauri runtime (e.g. unit tests).
  }
  return root.includes('\\') ? '\\' : '/';
}

function joinValidatedStoragePathSync(root: string, relativePath: string): string {
  const [dir, filename] = relativePath.split('/');
  if (!dir || !filename) {
    throw new Error('Ruta de almacenamiento local malformada.');
  }
  const separator = getPlatformSeparator(root);
  const trimmedRoot =
    root.endsWith('/') || root.endsWith('\\') ? root.slice(0, -1) : root;
  return `${trimmedRoot}${separator}${dir}${separator}${filename}`;
}

/**
 * Ensures /books and /covers subdirectories exist inside appDataDir via Rust and returns diagnostics.
 */
export async function ensureStorageDirectories(): Promise<StorageDiagnostics> {
  return invokeCommand('ensure_storage_directories');
}

export async function gcOrphanFiles(): Promise<GcReport> {
  return invokeCommand('gc_orphan_files');
}

/**
 * Resolves a strictly validated stored relative path (`books/<id>.(pdf|epub)` or `covers/<id>.webp`)
 * to an absolute path inside appDataDir without permitting traversal segments or extra IPC.
 */
export async function getAbsoluteStoragePath(relativePath: string): Promise<string> {
  if (!isSafeStoredBookPath(relativePath) && !isSafeStoredCoverPath(relativePath)) {
    throw new Error('Ruta de almacenamiento local inválida.');
  }
  const root = await getAppDataDir();
  return joinValidatedStoragePathSync(root, relativePath);
}

/**
 * Synchronously builds a WebView asset URL from a pre-fetched `appDataDir` and a strictly
 * validated cover path (`covers/<id>.webp`) with zero IPC calls.
 */
export function buildAssetUrlSync(
  appDataRoot: string,
  relativePath: string | null | undefined,
  cacheBust?: string | number | null,
): string | null {
  if (!appDataRoot || !relativePath || !isSafeStoredCoverPath(relativePath)) {
    return null;
  }

  const absolutePath = joinValidatedStoragePathSync(appDataRoot, relativePath);
  const assetUrl = convertFileSrc(absolutePath);
  if (!isSafeAssetUrl(assetUrl)) {
    return null;
  }

  if (cacheBust !== undefined && cacheBust !== null && cacheBust !== '') {
    return `${assetUrl}?v=${encodeURIComponent(String(cacheBust))}`;
  }
  return assetUrl;
}

/**
 * Converts a strictly validated stored cover path (`covers/<id>.webp`) into a WebView asset URL.
 */
export async function resolveAssetUrl(
  relativePath: string | null,
  cacheBust?: string | number | null,
): Promise<string | null> {
  if (!relativePath || !isSafeStoredCoverPath(relativePath)) {
    return null;
  }

  const root = await getAppDataDir();
  return buildAssetUrlSync(root, relativePath, cacheBust);
}

/**
 * Opens a native OS file picker inside Rust and registers selected paths as import-approved.
 */
export async function pickImportableFiles(): Promise<string[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invokeCommand('pick_importable_files');
}

export async function subscribeToFileDrops(handlers: {
  onEnter?: (paths: string[]) => void;
  onLeave?: () => void;
  onDrop: (paths: string[]) => void;
}): Promise<() => void> {
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload;
    if (payload.type === 'enter') {
      handlers.onEnter?.(payload.paths);
    } else if (payload.type === 'leave') {
      handlers.onLeave?.();
    } else if (payload.type === 'drop') {
      handlers.onDrop(payload.paths);
    }
  });

  return unlisten;
}

export async function copyExternalBookToLibrary(
  sourcePath: string,
  itemId: string,
  batchHashes: string[] = [],
): Promise<RustImportReport> {
  if (!isSafeItemId(itemId)) {
    throw new Error('Identificador de recurso inválido.');
  }
  return invokeCommand('import_book_file', {
    sourcePath,
    itemId,
    batchHashes,
  });
}

export async function readStoredFileBytes(relativePath: string): Promise<Uint8Array> {
  if (!isSafeStoredBookPath(relativePath)) {
    throw new Error('Ruta de libro local inválida.');
  }
  const buffer = await invokeBinaryRead('read_book_file', { relativePath });
  return new Uint8Array(buffer);
}

export async function readStoredCoverBytes(
  relativePath: string,
): Promise<Uint8Array | null> {
  if (!isSafeStoredCoverPath(relativePath)) {
    throw new Error('Ruta de portada local inválida.');
  }
  const buffer = await invokeBinaryRead('read_cover_file', { relativePath });
  return buffer.byteLength > 0 ? new Uint8Array(buffer) : null;
}

export async function pickCoverImageBytes(): Promise<Uint8Array | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const buffer = await invokeBinaryRead('pick_cover_image');
  return buffer.byteLength > 0 ? new Uint8Array(buffer) : null;
}

export async function readDroppedCoverImageBytes(
  sourcePath: string,
): Promise<Uint8Array | null> {
  if (!isTauriRuntime() || !sourcePath.trim()) {
    return null;
  }
  const buffer = await invokeBinaryRead('read_dropped_cover_image', {
    sourcePath,
  });
  return buffer.byteLength > 0 ? new Uint8Array(buffer) : null;
}

export async function writeCoverWebp(
  itemId: string,
  bytes: Uint8Array,
): Promise<string> {
  if (!isSafeItemId(itemId)) {
    throw new Error('Identificador de portada inválido.');
  }
  return invokeBinaryWrite('write_cover_webp', bytes, {
    'x-item-id': itemId,
  });
}

export async function removeStoredFile(relativePath: string | null): Promise<void> {
  if (!relativePath) return;
  if (!isSafeStoredBookPath(relativePath) && !isSafeStoredCoverPath(relativePath)) {
    return;
  }

  try {
    await invokeCommand('remove_stored_file', { relativePath });
  } catch {
    // Ignorar si el archivo ya fue eliminado manualmente del disco.
  }
}

export async function openStoredBook(relativePath: string): Promise<void> {
  if (!isSafeStoredBookPath(relativePath)) {
    throw new Error('La ruta del libro local no es válida para apertura externa.');
  }
  await invokeCommand('open_stored_book', { relativePath });
}

export async function revealStoredBook(relativePath: string): Promise<void> {
  if (!isSafeStoredBookPath(relativePath)) {
    throw new Error('La ruta del libro local no es válida.');
  }
  await invokeCommand('reveal_stored_book', { relativePath });
}

/**
 * Validates and opens an external `http://` or `https://` URL via Rust's opener command.
 */
export async function openExternalUrl(rawUrl: string): Promise<void> {
  if (!isSafeHttpUrl(rawUrl)) {
    return;
  }
  if (isTauriRuntime()) {
    await invokeCommand('open_external_url', { url: rawUrl.trim() });
    return;
  }
  window.open(rawUrl.trim(), '_blank', 'noopener,noreferrer');
}

function isValidZipAssetPath(path: string): boolean {
  if (!path || path.includes('\0') || path.includes('\\')) {
    return false;
  }
  const parts = path.split('/');
  if (parts.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return false;
  }
  const lower = path.trim().toLowerCase();
  if (lower.endsWith('.svg') || lower.endsWith('.svgz')) {
    return false;
  }
  return true;
}

function sanitizeProtocolZipPath(rawZipPath: string): string | null {
  const normalized = rawZipPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!isValidZipAssetPath(normalized)) {
    return null;
  }

  let decoded = normalized;
  for (let i = 0; i < 4; i += 1) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return null;
    }
    if (next === decoded) {
      break;
    }
    if (!isValidZipAssetPath(next)) {
      return null;
    }
    decoded = next;
  }

  if (decoded.includes('%')) {
    try {
      if (decodeURIComponent(decoded) !== decoded) {
        return null;
      }
    } catch {
      return null;
    }
  }

  return normalized;
}

/**
 * Builds a `librory-book://` streaming URL for a validated stored PDF/EPUB (`books/<id>.(pdf|epub)`).
 */
export function buildBookProtocolUrl(
  relativePath: string | null | undefined,
): string | null {
  if (!isSafeStoredBookPath(relativePath)) {
    return null;
  }
  const url = convertFileSrc(relativePath, 'librory-book');
  return isSafeBookProtocolUrl(url) ? url : null;
}

/**
 * Builds a `librory-book://` streaming URL for a validated raster asset inside a stored EPUB.
 */
export function buildEpubAssetUrl(
  relativeEpubPath: string | null | undefined,
  zipPath: string,
): string | null {
  if (!isSafeStoredBookPath(relativeEpubPath) || !relativeEpubPath.endsWith('.epub')) {
    return null;
  }
  const cleanZipPath = sanitizeProtocolZipPath(zipPath);
  if (!cleanZipPath) {
    return null;
  }
  const stem = relativeEpubPath.slice('books/'.length, -'.epub'.length);
  const url = convertFileSrc(`epub/${stem}/asset/${cleanZipPath}`, 'librory-book');
  return isSafeBookProtocolUrl(url) ? url : null;
}

export async function backupDatabase(): Promise<BackupReport | null> {
  return invokeCommand('backup_database');
}

export async function backupFullLibrary(): Promise<FullBackupReport | null> {
  return invokeCommand('backup_full_library');
}

export async function pickAndInspectBackup(): Promise<BackupInspectReport | null> {
  return invokeCommand('pick_and_inspect_backup');
}

export async function restoreBackup(restoreToken: string): Promise<RestoreReport> {
  return invokeCommand('restore_backup', { restoreToken });
}

export async function getStorageUsage(): Promise<StorageUsageReport> {
  return invokeCommand('get_storage_usage');
}

export async function openDataDirectory(): Promise<void> {
  return invokeCommand('open_data_directory');
}

export async function exportObsidianVaultFromDb(): Promise<VaultExportResult | null> {
  return invokeCommand('export_obsidian_vault_from_db');
}

export async function exportAnkiTsvFromDb(options?: {
  itemId?: string | null;
  suggestedFilename?: string | null;
}): Promise<AnkiExportReport | null> {
  return invokeCommand('export_anki_tsv_from_db', {
    itemId: options?.itemId ?? null,
    suggestedFilename: options?.suggestedFilename ?? null,
  });
}

export async function epubExtractMetadata(
  relativePath: string,
): Promise<EpubMetadataReport> {
  if (!isSafeStoredBookPath(relativePath) || !relativePath.endsWith('.epub')) {
    throw new Error('Ruta de archivo EPUB inválida.');
  }
  return invokeCommand('epub_extract_metadata', { relativePath });
}

export async function epubReadCoverImage(
  relativePath: string,
): Promise<Uint8Array | null> {
  if (!isSafeStoredBookPath(relativePath) || !relativePath.endsWith('.epub')) {
    throw new Error('Ruta de archivo EPUB inválida.');
  }
  const buffer = await invokeBinaryRead('epub_read_cover_image', {
    relativePath,
  });
  return buffer.byteLength > 0 ? new Uint8Array(buffer) : null;
}

export async function epubOpenBook(
  relativePath: string,
): Promise<EpubBookManifest> {
  if (!isSafeStoredBookPath(relativePath) || !relativePath.endsWith('.epub')) {
    throw new Error('Ruta de archivo EPUB inválida.');
  }
  return invokeCommand('epub_open_book', { relativePath });
}

export async function epubGetChapter(
  relativePath: string,
  chapterIndex: number,
): Promise<EpubChapterPayload> {
  if (!isSafeStoredBookPath(relativePath) || !relativePath.endsWith('.epub')) {
    throw new Error('Ruta de archivo EPUB inválida.');
  }
  return invokeCommand('epub_get_chapter', { relativePath, chapterIndex });
}

export async function fetchWebArticleHtml(url: string): Promise<FetchedWebPage> {
  if (!isSafeHttpUrl(url)) {
    throw new Error('Introduce una URL http:// o https:// válida.');
  }
  return invokeCommand('web_fetch_article_html', { url: url.trim() });
}

export async function fetchWebImagePreview(
  url: string,
): Promise<Uint8Array | null> {
  if (!isSafeHttpUrl(url)) {
    return null;
  }
  const buffer = await invokeBinaryRead('web_fetch_image_preview', {
    url: url.trim(),
  });
  return buffer.byteLength > 0 ? new Uint8Array(buffer) : null;
}

export async function saveWebArticleEpub(
  input: SaveWebArticleEpubInput,
): Promise<SavedWebArticleEpubReport> {
  if (!isSafeItemId(input.itemId)) {
    throw new Error('Identificador de artículo inválido.');
  }
  return invokeCommand('save_web_article_epub', { input });
}
