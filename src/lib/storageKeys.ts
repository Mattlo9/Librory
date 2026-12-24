export const PREFS_STORAGE_KEY = 'librory-prefs-v1';
export const LEGACY_UI_STORAGE_KEY = 'librory-ui-v1';
export const LEGACY_POMODORO_STORAGE_KEY = 'librory-pomodoro-v1';
export const DAILY_DIGEST_STORAGE_KEY = 'librory-daily-digest-v1';
export const EPUB_PREFS_STORAGE_KEY = 'librory-epub-prefs-v1';
export const EPUB_SCROLL_STORAGE_KEY = 'librory-epub-scroll-v1';
export const READER_WORKSPACE_STORAGE_KEY = 'librory-reader-workspace-v1';

export const ALL_RESETTABLE_STORAGE_KEYS = [
  PREFS_STORAGE_KEY,
  LEGACY_UI_STORAGE_KEY,
  LEGACY_POMODORO_STORAGE_KEY,
  DAILY_DIGEST_STORAGE_KEY,
  EPUB_PREFS_STORAGE_KEY,
  EPUB_SCROLL_STORAGE_KEY,
  READER_WORKSPACE_STORAGE_KEY,
] as const;
