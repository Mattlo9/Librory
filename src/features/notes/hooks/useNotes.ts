import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { libraryKeys } from '@/features/library/hooks/useLibraryData';
import { sanitizeFtsQuery } from '@/lib/text';
import { isTauriRuntime } from '@/services/db';
import {
  countNotesByItem,
  createNote,
  deleteNote,
  listNotesByItem,
  listNotesWithItems,
  searchNotesFts,
  type SearchNotesFtsOptions,
  updateNote,
} from '@/services/noteRepository';
import type {
  CreateNoteInput,
  NoteWithItem,
  UpdateNoteInput,
} from '@/types/domain';

function compareNotes(a: NoteWithItem, b: NoteWithItem): number {
  if (b.is_pinned !== a.is_pinned) {
    return b.is_pinned - a.is_pinned;
  }
  return b.updated_at.localeCompare(a.updated_at);
}

function upsertNoteInList(
  list: NoteWithItem[] | undefined,
  note: NoteWithItem,
): NoteWithItem[] | undefined {
  if (!list) return list;
  const next = list.filter((entry) => entry.id !== note.id);
  next.push(note);
  next.sort(compareNotes);
  return next;
}

function patchNoteListInPlace(
  list: NoteWithItem[] | undefined,
  updated: NoteWithItem,
): NoteWithItem[] | undefined {
  if (!list) return list;
  const idx = list.findIndex((entry) => entry.id === updated.id);
  if (idx < 0) return list;

  const prev = list[idx]!;
  const next = list.slice();
  next[idx] = updated;

  if (
    prev.is_pinned !== updated.is_pinned ||
    prev.updated_at !== updated.updated_at
  ) {
    const prevNeighbor = idx > 0 ? next[idx - 1] : undefined;
    const nextNeighbor = idx < next.length - 1 ? next[idx + 1] : undefined;
    const outOfOrder =
      (prevNeighbor !== undefined && compareNotes(prevNeighbor, updated) > 0) ||
      (nextNeighbor !== undefined && compareNotes(updated, nextNeighbor) > 0);
    if (outOfOrder) {
      next.sort(compareNotes);
    }
  }

  return next;
}

export function useNotesList(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.notes,
    queryFn: listNotesWithItems,
    enabled: tauriActive && enabled,
  });
}

export function useItemNotesCount(itemId: string | null | undefined) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.itemNotesCount(itemId ?? ''),
    queryFn: () => (itemId ? countNotesByItem(itemId) : Promise.resolve(0)),
    enabled: Boolean(tauriActive && itemId),
  });
}

export function useItemNotes(
  itemId: string | null | undefined,
  enabled = true,
) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.itemNotes(itemId ?? ''),
    queryFn: () => (itemId ? listNotesByItem(itemId) : Promise.resolve([])),
    enabled: Boolean(tauriActive && itemId && enabled),
  });
}

export function useSearchNotesFts(
  query: string,
  enabled: boolean,
  options?: SearchNotesFtsOptions,
) {
  const tauriActive = isTauriRuntime();
  const normalized = sanitizeFtsQuery(query);
  const folder = options?.folder;
  const itemId = options?.itemId;
  const unlinkedOnly = options?.unlinkedOnly;
  const limit = options?.limit ?? 50;

  return useQuery({
    queryKey: libraryKeys.searchNotesFts(
      normalized,
      folder,
      itemId,
      unlinkedOnly,
      limit,
    ),
    queryFn: () =>
      searchNotesFts(query, { folder, itemId, unlinkedOnly, limit }),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: keepPreviousData,
  });
}

export function useCreateNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateNoteInput) => createNote(input),
    onSuccess: (createdNote, variables) => {
      if (createdNote) {
        queryClient.setQueryData<NoteWithItem[]>(libraryKeys.notes, (prev) =>
          upsertNoteInList(prev, createdNote),
        );
        if (createdNote.item_id) {
          queryClient.setQueryData<NoteWithItem[]>(
            libraryKeys.itemNotes(createdNote.item_id),
            (prev) => upsertNoteInList(prev, createdNote),
          );
          queryClient.setQueryData<number>(
            libraryKeys.itemNotesCount(createdNote.item_id),
            (prev) => (typeof prev === 'number' ? prev + 1 : prev),
          );
        }
      }

      const targetItemId = createdNote?.item_id ?? variables.item_id ?? null;
      const invalidations: Array<Promise<void>> = [
        queryClient.invalidateQueries({ queryKey: libraryKeys.notes }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.searchNotesFtsRoot,
          refetchType: 'active',
        }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.activityStatsRoot,
        }),
      ];

      if (targetItemId) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: libraryKeys.itemNotes(targetItemId),
          }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.itemNotesCount(targetItemId),
          }),
        );
      }

      void Promise.all(invalidations);
    },
  });
}

export function useUpdateNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateNoteInput }) =>
      updateNote(id, patch),
    onSuccess: (updatedNote, variables) => {
      const invalidations: Array<Promise<void>> = [
        queryClient.invalidateQueries({
          queryKey: libraryKeys.searchNotesFtsRoot,
          refetchType: 'active',
        }),
      ];

      if (updatedNote) {
        queryClient.setQueryData<NoteWithItem[]>(libraryKeys.notes, (prev) =>
          patchNoteListInPlace(prev, updatedNote),
        );

        if (variables.patch.item_id !== undefined) {
          invalidations.push(
            queryClient.invalidateQueries({
              queryKey: libraryKeys.itemNotesRoot,
            }),
            queryClient.invalidateQueries({
              queryKey: libraryKeys.itemNotesCountRoot,
            }),
          );
        } else if (updatedNote.item_id) {
          queryClient.setQueryData<NoteWithItem[]>(
            libraryKeys.itemNotes(updatedNote.item_id),
            (prev) => patchNoteListInPlace(prev, updatedNote),
          );
        }
      } else {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: libraryKeys.notes }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.itemNotesRoot,
          }),
        );
      }

      void Promise.all(invalidations);
    },
  });
}

export function useDeleteNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteNote(id),
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.notes }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemNotesRoot }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.itemNotesCountRoot,
        }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.searchNotesFtsRoot,
          refetchType: 'active',
        }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.activityStatsRoot,
        }),
      ]);
    },
  });
}
