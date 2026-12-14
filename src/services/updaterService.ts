import type { Update } from '@tauri-apps/plugin-updater';
import { isTauriRuntime } from '@/ipc/client';

export function isUpdaterSupportedRuntime(): boolean {
  return isTauriRuntime();
}

export function isUpdaterDevMode(): boolean {
  return Boolean(import.meta.env.DEV);
}

export async function getAppVersionString(): Promise<string> {
  const { getVersion } = await import('@tauri-apps/api/app');
  return getVersion();
}

export async function checkAppUpdate(): Promise<Update | null> {
  const { check } = await import('@tauri-apps/plugin-updater');
  return check();
}

export async function relaunchAppProcess(): Promise<void> {
  const { relaunch } = await import('@tauri-apps/plugin-process');
  await relaunch();
}
