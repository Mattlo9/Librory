import { invoke } from '@tauri-apps/api/core';
import type { IpcCommandMap } from '@/ipc/commands';

/**
 * Checks whether the frontend is running inside a Tauri v2 WebView.
 */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window
  );
}

/**
 * Strongly typed wrapper over Tauri `invoke` using `IpcCommandMap`.
 */
export async function invokeCommand<K extends keyof IpcCommandMap>(
  command: K,
  ...args: IpcCommandMap[K]['args'] extends void
    ? []
    : [args: IpcCommandMap[K]['args']]
): Promise<IpcCommandMap[K]['result']> {
  if (!isTauriRuntime()) {
    throw new Error('SQLite y el sistema de archivos solo están disponibles dentro de Tauri.');
  }
  const payload = args[0] as Record<string, unknown> | undefined;
  return payload === undefined
    ? invoke<IpcCommandMap[K]['result']>(command)
    : invoke<IpcCommandMap[K]['result']>(command, payload);
}

/**
 * Invokes a binary-response Tauri command (raw `ArrayBuffer` payload).
 */
export async function invokeBinaryRead(
  command:
    | 'read_book_file'
    | 'epub_read_cover_image'
    | 'read_cover_file'
    | 'pick_cover_image'
    | 'read_dropped_cover_image'
    | 'web_fetch_image_preview',
  args?: { relativePath?: string; sourcePath?: string; url?: string },
): Promise<ArrayBuffer> {
  if (!isTauriRuntime()) {
    throw new Error('El sistema de archivos local solo está disponible dentro de Tauri.');
  }
  return args === undefined
    ? invoke<ArrayBuffer>(command)
    : invoke<ArrayBuffer>(command, args);
}

/**
 * Invokes a binary-request Tauri command sending raw bytes and headers.
 */
export async function invokeBinaryWrite(
  command: 'write_cover_webp',
  payload: Uint8Array,
  headers: Record<string, string>,
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('El sistema de archivos local solo está disponible dentro de Tauri.');
  }
  return invoke<string>(command, payload, { headers });
}
