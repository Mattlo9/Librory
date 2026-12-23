import type { NoteBacklink, NoteWithItem } from '@/types/domain';

export interface InspectorNoteEntry {
  id: string;
  title: string;
  folder: string | null;
  source: 'linked' | 'mention' | 'both';
}

/**
 * Merges notes directly linked to a book (`item_id`) with incoming `[[book title]]` mentions,
 * deduplicating by note id while preserving whether a note is linked, mentioned, or both.
 */
export function mergeItemNotesAndBacklinks(
  linkedNotes: readonly NoteWithItem[],
  backlinks: readonly NoteBacklink[],
): InspectorNoteEntry[] {
  const backlinkIds = new Set(backlinks.map((entry) => entry.id));
  const seenIds = new Set<string>();
  const merged: InspectorNoteEntry[] = [];

  for (const note of linkedNotes) {
    if (seenIds.has(note.id)) continue;
    seenIds.add(note.id);
    merged.push({
      id: note.id,
      title: note.title,
      folder: note.folder.trim() || null,
      source: backlinkIds.has(note.id) ? 'both' : 'linked',
    });
  }

  for (const mention of backlinks) {
    if (seenIds.has(mention.id)) continue;
    seenIds.add(mention.id);
    merged.push({
      id: mention.id,
      title: mention.title,
      folder: null,
      source: 'mention',
    });
  }

  return merged;
}
