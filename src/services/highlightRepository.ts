import { invokeCommand } from '@/ipc/client';
import { sanitizeFtsQuery } from '@/lib/text';
import type {
  CreateHighlightInput,
  Highlight,
  HighlightColor,
  HighlightWithItem,
  UpdateHighlightInput,
} from '@/types/domain';

export async function listHighlightsWithItems(): Promise<HighlightWithItem[]> {
  return invokeCommand('db_list_highlights_with_items');
}

export async function listHighlightsByItem(itemId: string): Promise<Highlight[]> {
  return invokeCommand('db_list_highlights_by_item', { itemId });
}

export async function createHighlight(
  input: CreateHighlightInput,
): Promise<Highlight> {
  if (!input.quote_text.trim()) {
    throw new Error('La cita del subrayado no puede estar vacía.');
  }
  return invokeCommand('db_create_highlight', { input });
}

export async function updateHighlight(
  id: string,
  patch: UpdateHighlightInput,
): Promise<Highlight | null> {
  return invokeCommand('db_update_highlight', { id, patch });
}

export interface SearchHighlightsFtsOptions {
  color?: HighlightColor | 'all' | null;
  itemId?: string | null;
  limit?: number;
}

export async function searchHighlightsFts(
  query: string,
  limitOrOptions: number | SearchHighlightsFtsOptions = 50,
): Promise<HighlightWithItem[]> {
  if (!sanitizeFtsQuery(query)) {
    return [];
  }
  const opts: SearchHighlightsFtsOptions =
    typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : limitOrOptions;
  const rawLimit = opts.limit ?? 50;
  const safeLimit =
    Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50;
  return invokeCommand('db_search_highlights_fts', {
    query,
    color: opts.color && opts.color !== 'all' ? opts.color : null,
    itemId: opts.itemId && opts.itemId !== 'all' ? opts.itemId : null,
    limit: safeLimit,
  });
}

export async function deleteHighlight(id: string): Promise<void> {
  await invokeCommand('db_delete_highlight', { id });
}
