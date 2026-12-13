import { sanitizeFtsQuery } from '@/lib/text';
import { invokeDb } from '@/services/db';
import { formatLocalDateKey } from '@/services/studySessionRepository';
import type {
  BulkCreateFlashcardsInput,
  CreateFlashcardInput,
  FlashcardStatsSummary,
  FlashcardWithItem,
  ReviewFlashcardInput,
  ReviewFlashcardResult,
  UpdateFlashcardInput,
} from '@/types/domain';

export async function listFlashcardsWithItems(): Promise<FlashcardWithItem[]> {
  return invokeDb<FlashcardWithItem[]>('db_list_flashcards_with_items');
}

export async function listDueFlashcards(
  localDate = formatLocalDateKey(new Date()),
  itemId?: string | null,
  limit = 200,
): Promise<FlashcardWithItem[]> {
  const safeLimit =
    Number.isFinite(limit) && limit > 0 ? Math.min(1000, Math.floor(limit)) : 200;
  return invokeDb<FlashcardWithItem[]>('db_list_due_flashcards', {
    localDate,
    itemId: itemId ?? null,
    limit: safeLimit,
  });
}

export async function listFlashcardHighlightIds(): Promise<string[]> {
  return invokeDb<string[]>('db_list_flashcard_highlight_ids');
}

export async function searchFlashcardsFts(
  query: string,
  limit = 50,
): Promise<FlashcardWithItem[]> {
  if (!sanitizeFtsQuery(query)) {
    return [];
  }
  const safeLimit =
    Number.isFinite(limit) && limit > 0 ? Math.min(200, Math.floor(limit)) : 50;
  return invokeDb<FlashcardWithItem[]>('db_search_flashcards_fts', {
    query,
    limit: safeLimit,
  });
}

export async function createFlashcard(
  input: CreateFlashcardInput,
): Promise<FlashcardWithItem> {
  if (!input.front_markdown.trim()) {
    throw new Error('El anverso de la flashcard no puede estar vacío.');
  }
  return invokeDb<FlashcardWithItem>('db_create_flashcard', {
    input: {
      ...input,
      highlight_id: input.highlight_id || null,
      item_id: input.item_id || null,
      due_date: input.due_date ?? formatLocalDateKey(new Date()),
    },
  });
}

export async function bulkCreateFlashcardsFromHighlights(
  input: Omit<BulkCreateFlashcardsInput, 'due_date'> & { due_date?: string },
): Promise<FlashcardWithItem[]> {
  const uniqueIds = Array.from(new Set(input.highlight_ids));
  if (uniqueIds.length === 0) return [];
  return invokeDb<FlashcardWithItem[]>(
    'db_bulk_create_flashcards_from_highlights',
    {
      input: {
        highlight_ids: uniqueIds,
        card_type: input.card_type ?? 'recall',
        due_date: input.due_date ?? formatLocalDateKey(new Date()),
        skip_existing: input.skip_existing ?? true,
      },
    },
  );
}

export async function updateFlashcard(
  id: string,
  patch: UpdateFlashcardInput,
): Promise<FlashcardWithItem | null> {
  if (patch.front_markdown !== undefined && !patch.front_markdown.trim()) {
    throw new Error('El anverso de la flashcard no puede estar vacío.');
  }
  return invokeDb<FlashcardWithItem | null>('db_update_flashcard', {
    id,
    patch,
  });
}

export async function resetFlashcardProgress(
  id: string,
  localDate = formatLocalDateKey(new Date()),
): Promise<FlashcardWithItem | null> {
  return invokeDb<FlashcardWithItem | null>('db_reset_flashcard_progress', {
    id,
    localDate,
  });
}

export async function deleteFlashcard(id: string): Promise<void> {
  await invokeDb<void>('db_delete_flashcard', { id });
}

export async function reviewFlashcard(
  input: ReviewFlashcardInput,
): Promise<ReviewFlashcardResult> {
  return invokeDb<ReviewFlashcardResult>('db_review_flashcard', { input });
}

export async function getFlashcardStats(
  localDate = formatLocalDateKey(new Date()),
): Promise<FlashcardStatsSummary> {
  return invokeDb<FlashcardStatsSummary>('db_get_flashcard_stats', {
    localDate,
  });
}
