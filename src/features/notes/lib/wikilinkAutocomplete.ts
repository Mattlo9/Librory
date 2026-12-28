import type { NoteMetaWithItem, PomodoroBookOption } from '@/types/domain';

export interface WikilinkQuery {
  /** Index of the opening `[[` in the note content. */
  start: number;
  /** Cursor offset immediately after the typed fragment. */
  end: number;
  /** Raw text between `[[` and the cursor. */
  query: string;
}

export type WikilinkSuggestionKind = 'note' | 'book';

export interface WikilinkSuggestion {
  key: string;
  kind: WikilinkSuggestionKind;
  id: string;
  title: string;
  subtitle: string | null;
}

const DEFAULT_SUGGESTION_LIMIT = 12;

interface NormalizedNoteEntry {
  id: string;
  title: string;
  normalizedTitle: string;
  subtitle: string | null;
}

interface NormalizedBookEntry {
  id: string;
  title: string;
  normalizedTitle: string;
  subtitle: string | null;
}

type NoteCandidateList = readonly Pick<NoteMetaWithItem, 'id' | 'title' | 'folder'>[];

const noteIndexCache = new WeakMap<NoteCandidateList, NormalizedNoteEntry[]>();
const bookIndexCache = new WeakMap<readonly PomodoroBookOption[], NormalizedBookEntry[]>();

export function normalizeForMatch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function getNormalizedNotes(notes: NoteCandidateList): NormalizedNoteEntry[] {
  const cached = noteIndexCache.get(notes);
  if (cached) return cached;

  const indexed: NormalizedNoteEntry[] = [];
  for (const note of notes) {
    const title = note.title.trim();
    if (!title) continue;
    indexed.push({
      id: note.id,
      title,
      normalizedTitle: normalizeForMatch(title),
      subtitle: note.folder.trim() || null,
    });
  }
  noteIndexCache.set(notes, indexed);
  return indexed;
}

function getNormalizedBooks(books: readonly PomodoroBookOption[]): NormalizedBookEntry[] {
  const cached = bookIndexCache.get(books);
  if (cached) return cached;

  const indexed: NormalizedBookEntry[] = [];
  for (const book of books) {
    const title = book.title.trim();
    if (!title) continue;
    indexed.push({
      id: book.id,
      title,
      normalizedTitle: normalizeForMatch(title),
      subtitle: book.author.trim() || null,
    });
  }
  bookIndexCache.set(books, indexed);
  return indexed;
}

/**
 * Detects an unclosed `[[...` wikilink trigger ending at the current collapsed cursor.
 * Returns null if the cursor is selecting text, inside a closed link, or separated by a newline.
 */
export function detectActiveWikilinkQuery(
  content: string,
  selectionStart: number,
  selectionEnd: number = selectionStart,
): WikilinkQuery | null {
  if (selectionStart !== selectionEnd || selectionStart < 2) {
    return null;
  }

  const clampedCursor = Math.min(selectionStart, content.length);
  const beforeCursor = content.slice(0, clampedCursor);
  const openIndex = beforeCursor.lastIndexOf('[[');
  if (openIndex === -1) {
    return null;
  }

  const fragment = beforeCursor.slice(openIndex + 2);
  if (
    fragment.includes('\n') ||
    fragment.includes('\r') ||
    fragment.includes(']') ||
    fragment.includes('[')
  ) {
    return null;
  }

  return {
    start: openIndex,
    end: clampedCursor,
    query: fragment,
  };
}

function getMatchScore(normalizedTitle: string, normalizedQuery: string): number {
  if (!normalizedQuery) return 0;
  if (normalizedTitle === normalizedQuery) return 0;
  if (normalizedTitle.startsWith(normalizedQuery)) return 1;
  const wordBoundaryIdx = normalizedTitle.indexOf(` ${normalizedQuery}`);
  if (wordBoundaryIdx >= 0) return 2;
  if (normalizedTitle.includes(normalizedQuery)) return 3;
  return -1;
}

/**
 * Filters and ranks note and library book suggestions for an active `[[wikilink]]` query.
 * Notes appear ahead of books when match quality ties.
 */
export function filterWikilinkSuggestions(params: {
  query: string;
  notes: readonly Pick<NoteMetaWithItem, 'id' | 'title' | 'folder'>[];
  books: readonly PomodoroBookOption[];
  excludeNoteId?: string;
  limit?: number;
}): WikilinkSuggestion[] {
  const { query, notes, books, excludeNoteId, limit = DEFAULT_SUGGESTION_LIMIT } = params;
  if (limit <= 0) return [];

  const normalizedQuery = normalizeForMatch(query);
  const ranked: Array<{
    score: number;
    kindRank: number;
    lowerTitle: string;
    suggestion: WikilinkSuggestion;
  }> = [];

  const normalizedNotes = getNormalizedNotes(notes);
  for (const note of normalizedNotes) {
    if (excludeNoteId && note.id === excludeNoteId) continue;
    const score = getMatchScore(note.normalizedTitle, normalizedQuery);
    if (score === -1) continue;

    ranked.push({
      score,
      kindRank: 0,
      lowerTitle: note.normalizedTitle,
      suggestion: {
        key: `note:${note.id}`,
        kind: 'note',
        id: note.id,
        title: note.title,
        subtitle: note.subtitle,
      },
    });
  }

  const normalizedBooks = getNormalizedBooks(books);
  for (const book of normalizedBooks) {
    const score = getMatchScore(book.normalizedTitle, normalizedQuery);
    if (score === -1) continue;

    ranked.push({
      score,
      kindRank: 1,
      lowerTitle: book.normalizedTitle,
      suggestion: {
        key: `book:${book.id}`,
        kind: 'book',
        id: book.id,
        title: book.title,
        subtitle: book.subtitle,
      },
    });
  }

  ranked.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.kindRank !== b.kindRank) return a.kindRank - b.kindRank;
    return a.lowerTitle.localeCompare(b.lowerTitle, 'es');
  });

  return ranked.slice(0, limit).map((entry) => entry.suggestion);
}

/**
 * Replaces the open wikilink fragment `[trigger.start, trigger.end)` with `[[targetTitle]]`.
 */
export function applyWikilinkSuggestion(
  content: string,
  trigger: WikilinkQuery,
  targetTitle: string,
): { content: string; cursorPosition: number } {
  const safeTitle = targetTitle
    .trim()
    .replace(/[\r\n[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const inserted = `[[${safeTitle}]]`;
  const trailingClose = content.startsWith(']]', trigger.end) ? 2 : 0;
  const nextContent =
    content.slice(0, trigger.start) + inserted + content.slice(trigger.end + trailingClose);
  return {
    content: nextContent,
    cursorPosition: trigger.start + inserted.length,
  };
}
