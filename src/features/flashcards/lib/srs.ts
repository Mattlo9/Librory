import type {
  Flashcard,
  FlashcardState,
  FlashcardType,
  HighlightWithItem,
  ReviewRating,
} from '@/types/domain';

export const MIN_EASE_FACTOR = 1.3;
export const MAX_EASE_FACTOR = 3.5;
export const DEFAULT_EASE_FACTOR = 2.5;
export const MAX_INTERVAL_DAYS = 3650;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAILY_DIGEST_STORAGE_KEY = 'librory-daily-digest-v1';
const MAX_DIGEST_REVIEWED_IDS = 500;

export interface Sm2PreviewOutcome {
  nextState: FlashcardState;
  nextRepetitions: number;
  nextIntervalDays: number;
  nextEaseFactor: number;
  nextLapses: number;
  nextDueDate: string;
}

export type ClozeSegment =
  | { kind: 'text'; text: string }
  | {
      kind: 'cloze';
      index: number;
      answer: string;
      hint: string | null;
      raw: string;
    };

export interface DailyDigestState {
  date: string;
  reviewedIds: string[];
  dailySize: 5 | 10;
}

export interface DailyDigestSelection {
  items: HighlightWithItem[];
  pending: HighlightWithItem[];
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

export function parseIsoDateToDays(isoDate: string): number | null {
  if (!ISO_DATE_RE.test(isoDate)) return null;
  const year = Number.parseInt(isoDate.slice(0, 4), 10);
  const month = Number.parseInt(isoDate.slice(5, 7), 10);
  const day = Number.parseInt(isoDate.slice(8, 10), 10);

  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    year < 1970 ||
    year > 2200 ||
    month < 1 ||
    month > 12
  ) {
    return null;
  }

  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    return null;
  }

  const yAdj = month <= 2 ? year - 1 : year;
  const era = Math.floor(yAdj / 400);
  const yoe = yAdj - era * 400;
  const mAdj = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mAdj + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function daysToIsoDate(days: number): string {
  const z = Math.trunc(days) + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe -
      Math.floor(doe / 1460) +
      Math.floor(doe / 36524) -
      Math.floor(doe / 146096)) /
      365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = month <= 2 ? y + 1 : y;

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function addDaysToIsoDate(isoDate: string, deltaDays: number): string {
  const baseDays = parseIsoDateToDays(isoDate);
  if (baseDays === null || !Number.isFinite(deltaDays)) {
    throw new Error('Fecha inválida para cálculo de intervalo SRS.');
  }
  return daysToIsoDate(baseDays + Math.trunc(deltaDays));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clampEase(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_EASE_FACTOR;
  return round2(Math.min(MAX_EASE_FACTOR, Math.max(MIN_EASE_FACTOR, value)));
}

function computeGoodInterval(
  repetitions: number,
  intervalDays: number,
  ef: number,
): number {
  if (repetitions <= 0) return 2;
  const base = Math.max(1, intervalDays);
  const hardFloor = Math.max(base + 1, Math.round(base * 1.2));
  const raw = Math.round(base * ef);
  if (repetitions === 1) {
    return Math.min(MAX_INTERVAL_DAYS, Math.max(6, hardFloor + 1, raw));
  }
  return Math.min(MAX_INTERVAL_DAYS, Math.max(hardFloor + 1, raw));
}

/**
 * Computes the next SM-2 interval and ease factor identically to `src-tauri/src/srs.rs`.
 */
export function computeSm2Preview(
  card: Pick<
    Flashcard,
    'state' | 'repetitions' | 'interval_days' | 'ease_factor' | 'lapses'
  >,
  rating: ReviewRating,
  todayLocalDate: string,
): Sm2PreviewOutcome {
  const ef = Number.isFinite(card.ease_factor)
    ? Math.min(MAX_EASE_FACTOR, Math.max(MIN_EASE_FACTOR, card.ease_factor))
    : DEFAULT_EASE_FACTOR;
  const reps = Math.max(0, Math.trunc(card.repetitions));
  const interval = Math.max(0, Math.trunc(card.interval_days));
  const lapses = Math.max(0, Math.trunc(card.lapses));

  let nextState: FlashcardState;
  let nextRepetitions: number;
  let nextIntervalDays: number;
  let nextEaseFactor: number;
  let nextLapses = lapses;

  if (rating === 1) {
    nextEaseFactor = clampEase(ef - 0.2);
    nextRepetitions = 0;
    nextIntervalDays = 0;
    nextLapses =
      lapses + (card.state === 'review' || card.state === 'relearning' ? 1 : 0);
    nextState =
      card.state === 'new' || card.state === 'learning'
        ? 'learning'
        : 'relearning';
  } else if (rating === 2) {
    nextEaseFactor = clampEase(ef - 0.15);
    if (reps === 0) {
      nextState = 'learning';
      nextRepetitions = 1;
      nextIntervalDays = 1;
    } else {
      const base = Math.max(1, interval);
      nextState = 'review';
      nextRepetitions = reps + 1;
      nextIntervalDays = Math.min(
        MAX_INTERVAL_DAYS,
        Math.max(base + 1, Math.round(base * 1.2)),
      );
    }
  } else if (rating === 3) {
    nextEaseFactor = clampEase(ef);
    nextState = 'review';
    nextIntervalDays = computeGoodInterval(reps, interval, ef);
    nextRepetitions = reps === 0 ? 1 : reps === 1 ? 2 : reps + 1;
  } else {
    nextEaseFactor = clampEase(ef + 0.15);
    nextState = 'review';
    if (reps === 0) {
      nextRepetitions = 2;
      nextIntervalDays = 4;
    } else if (reps === 1) {
      const goodInt = computeGoodInterval(reps, interval, ef);
      nextRepetitions = 2;
      nextIntervalDays = Math.min(
        MAX_INTERVAL_DAYS,
        Math.max(goodInt + 2, Math.round(goodInt * 1.3)),
      );
    } else {
      const base = Math.max(1, interval);
      const goodInt = computeGoodInterval(reps, interval, ef);
      nextRepetitions = reps + 1;
      nextIntervalDays = Math.min(
        MAX_INTERVAL_DAYS,
        Math.max(goodInt + 1, Math.round(base * ef * 1.3)),
      );
    }
  }

  return {
    nextState,
    nextRepetitions,
    nextIntervalDays,
    nextEaseFactor,
    nextLapses,
    nextDueDate: addDaysToIsoDate(todayLocalDate, nextIntervalDays),
  };
}

export function formatIntervalShort(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return 'hoy';
  const rounded = Math.round(days);
  if (rounded === 1) return '1 d';
  if (rounded < 14) return `${rounded} d`;
  if (rounded < 30) return `${Math.round(rounded / 7)} sem`;
  if (rounded < 365) return `${Math.max(1, Math.round(rounded / 30))} m`;
  const years = Number((rounded / 365).toFixed(1));
  return `${years} a`;
}

function parseAnkiClozeInner(inner: string): {
  index: number;
  answer: string;
  hint: string | null;
} {
  let index = 1;
  let body = inner;

  if (
    (inner[0] === 'c' || inner[0] === 'C') &&
    inner.length >= 4
  ) {
    const colonIdx = inner.indexOf('::', 1);
    if (colonIdx > 1 && colonIdx <= 4) {
      const numPart = inner.slice(1, colonIdx);
      if (/^\d+$/.test(numPart)) {
        const parsed = Number.parseInt(numPart, 10);
        if (parsed >= 1 && parsed <= 999) {
          index = parsed;
          body = inner.slice(colonIdx + 2);
        }
      }
    }
  }

  const hintIdx = body.indexOf('::');
  if (hintIdx >= 0) {
    const answer = body.slice(0, hintIdx);
    const hint = body.slice(hintIdx + 2).trim();
    return { index, answer, hint: hint || null };
  }

  return { index, answer: body, hint: null };
}

/**
 * Parses `{{answer}}`, `{{c1::answer}}`, and `{{c1::answer::hint}}` tokens in strict O(N) time
 * without regular expression backtracking.
 */
export function parseClozeSegments(text: string): ClozeSegment[] {
  if (!text) return [];

  const segments: ClozeSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const openIdx = text.indexOf('{{', cursor);
    if (openIdx === -1) {
      segments.push({ kind: 'text', text: text.slice(cursor) });
      break;
    }

    if (openIdx > cursor) {
      segments.push({ kind: 'text', text: text.slice(cursor, openIdx) });
    }

    const closeIdx = text.indexOf('}}', openIdx + 2);
    if (closeIdx === -1) {
      segments.push({ kind: 'text', text: text.slice(openIdx) });
      break;
    }

    const nestedOpenIdx = text.indexOf('{{', openIdx + 2);
    if (nestedOpenIdx !== -1 && nestedOpenIdx < closeIdx) {
      segments.push({ kind: 'text', text: text.slice(openIdx, nestedOpenIdx) });
      cursor = nestedOpenIdx;
      continue;
    }

    const raw = text.slice(openIdx, closeIdx + 2);
    const inner = text.slice(openIdx + 2, closeIdx);
    const parsed = parseAnkiClozeInner(inner);

    if (!parsed.answer.trim()) {
      segments.push({ kind: 'text', text: raw });
    } else {
      segments.push({
        kind: 'cloze',
        index: parsed.index,
        answer: parsed.answer,
        hint: parsed.hint,
        raw,
      });
    }

    cursor = closeIdx + 2;
  }

  return segments;
}

export function hasClozeTokens(text: string): boolean {
  return parseClozeSegments(text).some((seg) => seg.kind === 'cloze');
}

export function normalizeClozeForAnki(text: string): string {
  const segments = parseClozeSegments(text);
  if (segments.length === 0) return text;
  return segments
    .map((seg) => {
      if (seg.kind === 'text') return seg.text;
      return seg.hint
        ? `{{c${seg.index}::${seg.answer}::${seg.hint}}}`
        : `{{c${seg.index}::${seg.answer}}}`;
    })
    .join('');
}

export function wrapSelectionInCloze(
  text: string,
  selectionStart: number,
  selectionEnd: number,
): { nextText: string; cursorStart: number; cursorEnd: number } | null {
  const start = Math.max(0, Math.min(selectionStart, selectionEnd));
  const end = Math.min(text.length, Math.max(selectionStart, selectionEnd));
  const rawSlice = text.slice(start, end);
  const trimmed = rawSlice.trim();
  if (!trimmed) return null;

  const leadingWs = rawSlice.indexOf(trimmed);
  const actualStart = start + leadingWs;
  const actualEnd = actualStart + trimmed.length;

  const wrapped = `{{${trimmed}}}`;
  const nextText =
    text.slice(0, actualStart) + wrapped + text.slice(actualEnd);
  return {
    nextText,
    cursorStart: actualStart + 2,
    cursorEnd: actualStart + 2 + trimmed.length,
  };
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Selects a deterministic daily digest of highlights (Readwise-style), rotating by local date
 * and prioritizing highlights not yet converted into SRS flashcards.
 */
export function selectDailyHighlightDigest(
  highlights: HighlightWithItem[],
  todayLocalDate: string,
  reviewedIdsToday: ReadonlySet<string>,
  convertedHighlightIds: ReadonlySet<string>,
  limit: number,
): DailyDigestSelection {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  if (highlights.length === 0) {
    return { items: [], pending: [] };
  }

  const scored = highlights.map((entry) => ({
    entry,
    converted: convertedHighlightIds.has(entry.id) ? 1 : 0,
    score: fnv1a32(`${todayLocalDate}::${entry.id}`),
  }));

  scored.sort((a, b) => {
    if (a.converted !== b.converted) return a.converted - b.converted;
    if (a.score !== b.score) return a.score - b.score;
    return a.entry.id.localeCompare(b.entry.id);
  });

  const items = scored.slice(0, safeLimit).map((s) => s.entry);
  const pending = items.filter((entry) => !reviewedIdsToday.has(entry.id));
  return { items, pending };
}

export function buildHighlightCardDraft(
  highlight: Pick<HighlightWithItem, 'quote_text' | 'note_markdown'>,
  cardType: FlashcardType,
): { front: string; back: string } {
  const quote = highlight.quote_text.trim();
  const note = highlight.note_markdown.trim();

  if (cardType === 'qa') {
    return {
      front: note,
      back: quote,
    };
  }
  return {
    front: quote,
    back: note,
  };
}

export function readDailyDigestState(todayLocalDate: string): DailyDigestState {
  const fallback: DailyDigestState = {
    date: todayLocalDate,
    reviewedIds: [],
    dailySize: 5,
  };

  try {
    const raw = window.localStorage.getItem(DAILY_DIGEST_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return fallback;
    }

    const dailySize: 5 | 10 = parsed.dailySize === 10 ? 10 : 5;
    if (parsed.date !== todayLocalDate) {
      return { date: todayLocalDate, reviewedIds: [], dailySize };
    }

    const reviewedIds: string[] = [];
    if (Array.isArray(parsed.reviewedIds)) {
      const seen = new Set<string>();
      for (const entry of parsed.reviewedIds) {
        if (
          typeof entry === 'string' &&
          entry.length > 0 &&
          entry.length <= 80 &&
          !seen.has(entry)
        ) {
          seen.add(entry);
          reviewedIds.push(entry);
          if (reviewedIds.length >= MAX_DIGEST_REVIEWED_IDS) break;
        }
      }
    }

    return { date: todayLocalDate, reviewedIds, dailySize };
  } catch {
    return fallback;
  }
}

export function writeDailyDigestState(state: DailyDigestState): void {
  try {
    const sanitized: DailyDigestState = {
      date: state.date,
      dailySize: state.dailySize === 10 ? 10 : 5,
      reviewedIds: state.reviewedIds.slice(0, MAX_DIGEST_REVIEWED_IDS),
    };
    window.localStorage.setItem(
      DAILY_DIGEST_STORAGE_KEY,
      JSON.stringify(sanitized),
    );
  } catch {
    // Ignore storage quota errors in restricted WebViews.
  }
}
