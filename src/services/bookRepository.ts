import { invokeCommand } from '@/ipc/client';
import { isValidCoverPreset } from '@/lib/coverPresets';
import { formatLocalDateKey } from '@/lib/date';
import { sanitizeFtsQuery } from '@/lib/text';
import {
  isSafeHttpUrl,
  isSafeItemFilePath,
  isSafeStoredCoverPath,
} from '@/lib/validation';
import type {
  CommandPaletteSearchPayload,
  CreateItemInput,
  FtsSearchResult,
  ItemFilter,
  ItemStatus,
  ItemType,
  LibraryBootstrapPayload,
  LibraryItem,
  LibraryItemWithRelations,
  LibraryViewSnapshotPayload,
  NavigationCounts,
  SaveReadingProgressInput,
  UpdateItemInput,
} from '@/types/domain';

export async function bootstrapLibrary(options: {
  filter?: ItemFilter;
  localDate?: string;
  includeNotes?: boolean;
} = {}): Promise<LibraryBootstrapPayload> {
  return invokeCommand('db_bootstrap_library', {
    filter: options.filter,
    localDate: options.localDate ?? formatLocalDateKey(new Date()),
    includeNotes: options.includeNotes ?? false,
  });
}

export async function getLibraryViewSnapshot(options: {
  filter?: ItemFilter;
  includeNotes?: boolean;
} = {}): Promise<LibraryViewSnapshotPayload> {
  return invokeCommand('db_get_library_view_snapshot', {
    filter: options.filter,
    includeNotes: options.includeNotes ?? false,
  });
}

function clampSearchLimit(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0
    ? Math.min(200, Math.floor(value))
    : fallback;
}

export async function commandPaletteSearch(options: {
  query: string;
  itemsLimit?: number;
  highlightsLimit?: number;
  bookmarksLimit?: number;
  contentLimit?: number;
}): Promise<CommandPaletteSearchPayload> {
  if (!sanitizeFtsQuery(options.query)) {
    return {
      items: [],
      highlights: [],
      bookmarks: [],
      book_content: { hits: [], totalHits: 0, matchedBooks: 0 },
    };
  }

  return invokeCommand('db_command_palette_search', {
    query: options.query,
    itemsLimit: clampSearchLimit(options.itemsLimit, 25),
    highlightsLimit: clampSearchLimit(options.highlightsLimit, 8),
    bookmarksLimit: clampSearchLimit(options.bookmarksLimit, 8),
    contentLimit: clampSearchLimit(options.contentLimit, 6),
  });
}

export async function listItems(filter: ItemFilter = {}): Promise<LibraryItem[]> {
  return invokeCommand('db_list_items', { filter });
}

export async function listItemsWithRelations(
  filter: ItemFilter = {},
): Promise<LibraryItemWithRelations[]> {
  return invokeCommand('db_list_items_with_relations', { filter });
}

export async function getItemWithRelationsById(
  id: string,
): Promise<LibraryItemWithRelations | null> {
  return invokeCommand('db_get_item_with_relations_by_id', { id });
}

export async function findItemsBySourceUrl(
  sourceUrl: string,
): Promise<LibraryItem[]> {
  if (!isSafeHttpUrl(sourceUrl)) {
    return [];
  }
  return invokeCommand('db_find_items_by_source_url', {
    sourceUrl: sourceUrl.trim(),
  });
}

export async function createItem(input: CreateItemInput): Promise<LibraryItem> {
  if (!isSafeItemFilePath(input.file_path)) {
    throw new Error('Ruta de archivo del recurso no permitida.');
  }
  if (input.cover_path && !isSafeStoredCoverPath(input.cover_path)) {
    throw new Error('Ruta de portada no permitida.');
  }
  if (input.cover_preset && !isValidCoverPreset(input.cover_preset)) {
    throw new Error('Plantilla de portada no permitida.');
  }
  if (input.source_url && !isSafeHttpUrl(input.source_url)) {
    throw new Error('URL de origen no permitida.');
  }
  if (
    input.rating !== undefined &&
    input.rating !== null &&
    (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5)
  ) {
    throw new Error('La calificación debe ser un número entero entre 1 y 5.');
  }
  if (
    input.publication_year !== undefined &&
    input.publication_year !== null &&
    (!Number.isInteger(input.publication_year) ||
      input.publication_year < 1 ||
      input.publication_year > 2100)
  ) {
    throw new Error('El año de publicación debe estar entre 1 y 2100.');
  }
  return invokeCommand('db_create_item', { input });
}

export async function updateItem(
  id: string,
  patch: UpdateItemInput,
): Promise<LibraryItem | null> {
  if (patch.cover_path && !isSafeStoredCoverPath(patch.cover_path)) {
    throw new Error('Ruta de portada no permitida.');
  }
  if (patch.cover_preset && !isValidCoverPreset(patch.cover_preset)) {
    throw new Error('Plantilla de portada no permitida.');
  }
  if (patch.source_url && !isSafeHttpUrl(patch.source_url)) {
    throw new Error('URL de origen no permitida.');
  }
  if (
    patch.rating !== undefined &&
    patch.rating !== null &&
    (!Number.isInteger(patch.rating) || patch.rating < 1 || patch.rating > 5)
  ) {
    throw new Error('La calificación debe ser un número entero entre 1 y 5.');
  }
  if (
    patch.publication_year !== undefined &&
    patch.publication_year !== null &&
    (!Number.isInteger(patch.publication_year) ||
      patch.publication_year < 1 ||
      patch.publication_year > 2100)
  ) {
    throw new Error('El año de publicación debe estar entre 1 y 2100.');
  }
  return invokeCommand('db_update_item', { id, patch });
}

export async function bulkUpdateItemsStatus(
  ids: string[],
  status: ItemStatus,
): Promise<void> {
  const uniqueIds = Array.from(new Set(ids));
  if (uniqueIds.length === 0) return;
  await invokeCommand('db_bulk_update_items_status', {
    ids: uniqueIds,
    status,
  });
}

export async function bulkDeleteItems(
  ids: string[],
): Promise<Array<{ id: string; file_path: string; cover_path: string | null }>> {
  const uniqueIds = Array.from(new Set(ids));
  if (uniqueIds.length === 0) return [];
  return invokeCommand('db_bulk_delete_items', { ids: uniqueIds });
}

export async function saveReadingProgress(
  input: SaveReadingProgressInput,
): Promise<LibraryItem | null> {
  if (!Number.isFinite(input.currentPage)) {
    throw new Error('La página actual debe ser un número válido.');
  }
  if (input.pageCount !== undefined && !Number.isFinite(input.pageCount)) {
    throw new Error('El total de páginas debe ser un número válido.');
  }
  return invokeCommand('db_save_reading_progress', { input });
}

export async function searchItemsFts(
  query: string,
  limit = 40,
): Promise<FtsSearchResult[]> {
  if (!sanitizeFtsQuery(query)) {
    return [];
  }
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(200, Math.floor(limit)) : 40;
  return invokeCommand('db_search_items_fts', {
    query,
    limit: safeLimit,
  });
}

export async function getItemCountsByType(
  filter: Omit<ItemFilter, 'type' | 'sortBy' | 'limit'> = {},
): Promise<Record<ItemType | 'all', number>> {
  return invokeCommand('db_get_item_counts_by_type', { filter });
}

export async function getItemCountsByStatus(
  filter: Omit<ItemFilter, 'status' | 'sortBy' | 'limit'> = {},
): Promise<Record<ItemStatus | 'all', number>> {
  return invokeCommand('db_get_item_counts_by_status', { filter });
}

export async function getNavigationCounts(
  localDate = formatLocalDateKey(new Date()),
): Promise<NavigationCounts> {
  return invokeCommand('db_get_navigation_counts', { localDate });
}

export async function hasSampleItems(): Promise<boolean> {
  return invokeCommand('db_has_sample_items');
}
