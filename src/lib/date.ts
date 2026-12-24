const ISO_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats a Date in the user's local calendar as YYYY-MM-DD (never UTC).
 */
export function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Parses a YYYY-MM-DD local date key at local noon to avoid DST shifts.
 * Rejects impossible calendar dates (e.g. 2026-02-31) via round-trip validation.
 */
export function parseLocalDateKey(key: string): Date | null {
  if (!ISO_DATE_KEY_RE.test(key)) return null;
  const year = Number.parseInt(key.slice(0, 4), 10);
  const month = Number.parseInt(key.slice(5, 7), 10);
  const day = Number.parseInt(key.slice(8, 10), 10);
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

const YEAR_TOKEN_RE = /(?:^|\D)(\d{4})(?:\D|$)/;

/**
 * Extracts a standalone 4-digit publication year (1000–2100) from a date string.
 */
export function extractYearFromDateString(
  raw: string | null | undefined,
): number | null {
  if (!raw) return null;
  const match = YEAR_TOKEN_RE.exec(raw.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1] ?? '', 10);
  if (!Number.isFinite(year) || year < 1000 || year > 2100) {
    return null;
  }
  return year;
}

/**
 * Converts an ISO timestamp or YYYY-MM-DD key to a local calendar YYYY-MM-DD key.
 * Returns empty string when missing or invalid.
 */
export function isoTimestampToLocalDateKey(
  iso: string | null | undefined,
): string {
  if (!iso) return '';
  const trimmed = iso.trim();
  if (!trimmed) return '';
  if (ISO_DATE_KEY_RE.test(trimmed)) {
    return parseLocalDateKey(trimmed) ? trimmed : '';
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    const prefix = trimmed.slice(0, 10);
    return parseLocalDateKey(prefix) ? prefix : '';
  }
  return formatLocalDateKey(date);
}

/**
 * Converts a validated local YYYY-MM-DD date key to an ISO timestamp at local noon
 * so round-trips and SQLite `localtime` queries stay on the exact same calendar day.
 */
export function localDateKeyToIsoNoon(dateKey: string): string | null {
  const trimmed = dateKey.trim();
  if (!trimmed) return null;
  const parsed = parseLocalDateKey(trimmed);
  if (!parsed) return null;
  return parsed.toISOString();
}

const HUMAN_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('es', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

/**
 * Formats an ISO timestamp for read-only display in Spanish.
 */
export function formatHumanDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const trimmed = iso.trim();
  if (!trimmed) return '';
  const date = ISO_DATE_KEY_RE.test(trimmed)
    ? parseLocalDateKey(trimmed)
    : new Date(trimmed);
  if (!date || Number.isNaN(date.getTime())) return '';
  return HUMAN_DATE_TIME_FORMATTER.format(date);
}
