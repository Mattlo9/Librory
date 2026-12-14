import { DAILY_DIGEST_STORAGE_KEY } from '@/lib/storageKeys';
import type { FlashcardType, HighlightWithItem } from '@/types/domain';

const MAX_DIGEST_REVIEWED_IDS = 500;

export interface DailyDigestState {
  date: string;
  reviewedIds: string[];
  dailySize: 5 | 10;
}

export interface DailyDigestSelection {
  items: HighlightWithItem[];
  pending: HighlightWithItem[];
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
