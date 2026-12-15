import { invokeCommand } from '@/ipc/client';
import { sanitizeFtsQuery } from '@/lib/text';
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
  return invokeCommand('db_replace_book_content_index', { input });
}

export async function indexEpubBook(
  itemId: string,
  relativePath: string,
): Promise<BookIndexStatus> {
  return invokeCommand('db_index_epub_book', { itemId, relativePath });
}

export async function searchBookContentFts(
  filter: BookContentSearchFilter,
): Promise<BookContentSearchResponse> {
  const sanitized = sanitizeFtsQuery(filter.query);
  if (!sanitized) {
    return EMPTY_SEARCH_RESPONSE;
  }

  return invokeCommand('db_search_book_content_fts', {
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
  return invokeCommand('db_get_book_index_summary');
}

export async function getItemIndexStatus(
  itemId: string,
): Promise<BookIndexStatus | null> {
  return invokeCommand('db_get_item_index_status', {
    itemId,
  });
}

export async function listUnindexedLocalBooks(options?: {
  includeErrors?: boolean;
  includeAll?: boolean;
  limit?: number;
}): Promise<UnindexedBookCandidate[]> {
  return invokeCommand('db_list_unindexed_local_books', {
    includeErrors: options?.includeErrors ?? false,
    includeAll: options?.includeAll ?? false,
    limit: options?.limit ?? 500,
  });
}
