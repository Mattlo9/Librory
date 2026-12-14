import { invokeCommand } from '@/ipc/client';
import { sanitizeFtsQuery } from '@/lib/text';
import { sanitizeNoteFolder } from '@/lib/validation';
import type {
  CreateNoteInput,
  NoteBacklink,
  NoteMetaWithItem,
  NoteWithItem,
  UpdateNoteInput,
} from '@/types/domain';

/**
 * Strips leading `#`, normalizes whitespace, and deduplicates note tags while preserving order.
 */
export function normalizeNoteTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const raw of tags.slice(0, 64)) {
    const cleaned = raw
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .trim()
      .replace(/^#+/, '')
      .replace(/\s+/g, '-')
      .slice(0, 64);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(cleaned);
  }

  return normalized;
}

export async function listNotesMeta(): Promise<NoteMetaWithItem[]> {
  return invokeCommand('db_list_notes_meta');
}

export async function listNotesWithItems(): Promise<NoteWithItem[]> {
  return invokeCommand('db_list_notes_with_items');
}

export async function countNotesByItem(itemId: string): Promise<number> {
  return invokeCommand('db_count_notes_by_item', { itemId });
}

export async function listNotesByItem(itemId: string): Promise<NoteWithItem[]> {
  return invokeCommand('db_list_notes_by_item', { itemId });
}

export async function getNoteById(id: string): Promise<NoteWithItem | null> {
  return invokeCommand('db_get_note_by_id', { id });
}

export async function listNoteBacklinks(
  excludeId: string,
  title: string,
): Promise<NoteBacklink[]> {
  if (!title.trim()) return [];
  return invokeCommand('db_list_note_backlinks', { excludeId, title });
}

export interface SearchNotesFtsOptions {
  folder?: string | null;
  itemId?: string | null;
  unlinkedOnly?: boolean;
  limit?: number;
}

export async function searchNotesFts(
  query: string,
  limitOrOptions: number | SearchNotesFtsOptions = 50,
): Promise<NoteMetaWithItem[]> {
  if (!sanitizeFtsQuery(query)) {
    return [];
  }
  const opts: SearchNotesFtsOptions =
    typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : limitOrOptions;
  const rawLimit = opts.limit ?? 50;
  const safeLimit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(200, Math.floor(rawLimit))
      : 50;
  const rawFolder = opts.folder;
  const folder =
    rawFolder === undefined || rawFolder === null || rawFolder === 'all'
      ? null
      : rawFolder === '__root__' || rawFolder.trim() === ''
        ? ''
        : rawFolder.trim();
  const unlinkedOnly = Boolean(opts.unlinkedOnly || opts.itemId === '__none__');
  const itemId =
    !unlinkedOnly && opts.itemId && opts.itemId !== 'all'
      ? opts.itemId
      : null;

  return invokeCommand('db_search_notes_fts', {
    query,
    folder,
    itemId,
    unlinkedOnly,
    limit: safeLimit,
  });
}

export async function createNote(input: CreateNoteInput): Promise<NoteWithItem> {
  return invokeCommand('db_create_note', {
    input: {
      ...input,
      folder: input.folder !== undefined ? sanitizeNoteFolder(input.folder) : '',
      tags: normalizeNoteTags(input.tags ?? []),
    },
  });
}

export async function updateNote(
  id: string,
  patch: UpdateNoteInput,
): Promise<NoteWithItem | null> {
  return invokeCommand('db_update_note', {
    id,
    patch: {
      ...patch,
      ...(patch.folder !== undefined ? { folder: sanitizeNoteFolder(patch.folder) } : {}),
      ...(patch.tags !== undefined ? { tags: normalizeNoteTags(patch.tags) } : {}),
    },
  });
}

export async function deleteNote(id: string): Promise<void> {
  await invokeCommand('db_delete_note', { id });
}
