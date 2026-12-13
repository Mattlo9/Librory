import { sanitizeFtsQuery } from '@/lib/text';
import { invokeDb } from '@/services/db';
import type {
  BookContentSearchFilter,
  BookContentSearchResponse,
  BookIndexStatus,
  BookIndexSummary,
  ReplaceBookContentInput,
  UnindexedBookCandidate,
} from '@/types/domain';

const EMPTY_SEARCH_RESPONSE: BookContentSearchResponse = {
  hits: [],
  totalHits: 0,
  matchedBooks: 0,
};

export async function replaceBookContentIndex(
  input: ReplaceBookContentInput,
): Promise<BookIndexStatus> {
  return invokeDb<BookIndexStatus>('db_replace_book_content_index', { input });
}

export async function searchBookContentFts(
  filter: BookContentSearchFilter,
): Promise<BookContentSearchResponse> {
  const sanitized = sanitizeFtsQuery(filter.query);
  if (!sanitized) {
    return EMPTY_SEARCH_RESPONSE;
  }

  return invokeDb<BookContentSearchResponse>('db_search_book_content_fts', {
    query: filter.query,
    itemId: filter.itemId ?? null,
    fileFormat:
      filter.fileFormat && filter.fileFormat !== 'all'
        ? filter.fileFormat
        : null,
    itemType:
      filter.itemType && filter.itemType !== 'all' ? filter.itemType : null,
    limit: filter.limit ?? 50,
    offset: filter.offset ?? 0,
  });
}

export async function getBookIndexSummary(): Promise<BookIndexSummary> {
  return invokeDb<BookIndexSummary>('db_get_book_index_summary');
}

export async function getItemIndexStatus(
  itemId: string,
): Promise<BookIndexStatus | null> {
  return invokeDb<BookIndexStatus | null>('db_get_item_index_status', {
    itemId,
  });
}

export async function listUnindexedLocalBooks(options?: {
  includeErrors?: boolean;
  includeAll?: boolean;
  limit?: number;
}): Promise<UnindexedBookCandidate[]> {
  return invokeDb<UnindexedBookCandidate[]>('db_list_unindexed_local_books', {
    includeErrors: options?.includeErrors ?? false,
    includeAll: options?.includeAll ?? false,
    limit: options?.limit ?? 500,
  });
}

export async function clearBookContentIndex(itemId?: string): Promise<void> {
  await invokeDb<void>('db_clear_book_content_index', {
    itemId: itemId ?? null,
  });
}
