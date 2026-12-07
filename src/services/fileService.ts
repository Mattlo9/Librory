import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { appDataDir, sep } from '@tauri-apps/api/path';
import {
  isSafeAssetUrl,
  isSafeHttpUrl,
  isSafeItemId,
  isSafeStoredBookPath,
  isSafeStoredCoverPath,
} from '@/lib/validation';
import { isTauriRuntime } from '@/services/db';
import type { FileFormat, StorageDiagnostics } from '@/types/domain';

export const BOOKS_DIR = 'books';
export const COVERS_DIR = 'covers';
export const DB_FILENAME = 'library.db';

export interface RustImportReport {
  status: 'imported' | 'duplicate';
  itemId: string;
  filePath: string;
  fileFormat: FileFormat;
  fileSize: number;
  fileHash: string;
  originalFilename: string;
}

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
  if (!isTauriRuntime()) {
    throw new Error('El sistema de archivos local solo está disponible dentro de Tauri.');
  }

  return invoke<StorageDiagnostics>('ensure_storage_directories');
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
  return invoke<string[]>('pick_importable_files');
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
  return invoke<RustImportReport>('import_book_file', {
    sourcePath,
    itemId,
    batchHashes,
  });
}

export async function readStoredFileBytes(relativePath: string): Promise<Uint8Array> {
  if (!isSafeStoredBookPath(relativePath)) {
    throw new Error('Ruta de libro local inválida.');
  }
  const buffer = await invoke<ArrayBuffer>('read_book_file', { relativePath });
  return new Uint8Array(buffer);
}

export async function writeCoverWebp(
  itemId: string,
  bytes: Uint8Array,
): Promise<string> {
  if (!isSafeItemId(itemId)) {
    throw new Error('Identificador de portada inválido.');
  }
  return invoke<string>('write_cover_webp', bytes, {
    headers: { 'x-item-id': itemId },
  });
}

export async function removeStoredFile(relativePath: string | null): Promise<void> {
  if (!relativePath) return;
  if (!isSafeStoredBookPath(relativePath) && !isSafeStoredCoverPath(relativePath)) {
    return;
  }

  try {
    await invoke<void>('remove_stored_file', { relativePath });
  } catch {
    // Ignorar si el archivo ya fue eliminado manualmente del disco.
  }
}

export async function openStoredBook(relativePath: string): Promise<void> {
  if (!isSafeStoredBookPath(relativePath)) {
    throw new Error('La ruta del libro local no es válida para apertura externa.');
  }
  await invoke<void>('open_stored_book', { relativePath });
}

export async function revealStoredBook(relativePath: string): Promise<void> {
  if (!isSafeStoredBookPath(relativePath)) {
    throw new Error('La ruta del libro local no es válida.');
  }
  await invoke<void>('reveal_stored_book', { relativePath });
}

/**
 * Validates and opens an external `http://` or `https://` URL via Rust's opener command.
 */
export async function openExternalUrl(rawUrl: string): Promise<void> {
  if (!isSafeHttpUrl(rawUrl)) {
    return;
  }
  if (isTauriRuntime()) {
    await invoke<void>('open_external_url', { url: rawUrl.trim() });
    return;
  }
  window.open(rawUrl.trim(), '_blank', 'noopener,noreferrer');
}
