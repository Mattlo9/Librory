import { invokeCommand } from '@/ipc/client';
import { sanitizeFtsQuery } from '@/lib/text';
import type {
  Bookmark,
  BookmarkWithItem,
  CreateBookmarkInput,
  UpdateBookmarkInput,
} from '@/types/domain';

export async function listBookmarksByItem(itemId: string): Promise<Bookmark[]> {
  return invokeCommand('db_list_bookmarks_by_item', { itemId });
}

export async function listBookmarksWithItems(): Promise<BookmarkWithItem[]> {
  return invokeCommand('db_list_bookmarks_with_items');
}

export async function createBookmark(
  input: CreateBookmarkInput,
): Promise<Bookmark> {
  if (!Number.isInteger(input.page_number) || input.page_number <= 0) {
    throw new Error('El número de página o capítulo debe ser positivo.');
  }
  return invokeCommand('db_create_bookmark', {
    input: {
      ...input,
      title: input.title?.trim() ?? '',
      note: input.note?.trim() ?? '',
    },
  });
}

export async function updateBookmark(
  id: string,
  patch: UpdateBookmarkInput,
): Promise<Bookmark | null> {
  if (
    patch.page_number !== undefined &&
    (!Number.isInteger(patch.page_number) || patch.page_number <= 0)
  ) {
    throw new Error('El número de página o capítulo debe ser positivo.');
  }
  return invokeCommand('db_update_bookmark', {
    id,
    patch: {
      ...patch,
      ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
      ...(patch.note !== undefined ? { note: patch.note.trim() } : {}),
    },
  });
}

export async function deleteBookmark(id: string): Promise<void> {
  await invokeCommand('db_delete_bookmark', { id });
}

export interface SearchBookmarksFtsOptions {
  itemId?: string | null;
  limit?: number;
}

export async function searchBookmarksFts(
  query: string,
  options: SearchBookmarksFtsOptions = {},
): Promise<BookmarkWithItem[]> {
  if (!sanitizeFtsQuery(query)) {
    return [];
  }
  const rawLimit = options.limit ?? 50;
  const safeLimit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(200, Math.floor(rawLimit))
      : 50;
  return invokeCommand('db_search_bookmarks_fts', {
    query,
    itemId: options.itemId && options.itemId !== 'all' ? options.itemId : null,
    limit: safeLimit,
  });
}
