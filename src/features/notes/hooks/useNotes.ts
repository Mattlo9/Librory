import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauriRuntime } from '@/ipc/client';
import { sanitizeFtsQuery } from '@/lib/text';
import { invalidateNoteMutation } from '@/query/invalidations';
import { FTS_GC_TIME, queryKeys } from '@/query/keys';
import {
  countNotesByItem,
  createNote,
  deleteNote,
  getNoteById,
  listNoteBacklinks,
  listNotesByItem,
  listNotesMeta,
  listNotesWithItems,
  searchNotesFts,
  type SearchNotesFtsOptions,
  updateNote,
} from '@/services/noteRepository';
import { useReaderWorkspaceStore } from '@/store/readerWorkspaceStore';
import type {
  CreateNoteInput,
  NoteMetaWithItem,
  NoteWithItem,
  UpdateNoteInput,
} from '@/types/domain';

function compareNotesByOrder<T extends { is_pinned: number; updated_at: string }>(
  a: T,
  b: T,
): number {
  if (b.is_pinned !== a.is_pinned) {
    return b.is_pinned - a.is_pinned;
  }
  return b.updated_at.localeCompare(a.updated_at);
}

export function toNoteMeta(note: NoteWithItem): NoteMetaWithItem {
  const snippet = note.content
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  return {
    id: note.id,
    title: note.title,
    snippet,
    folder: note.folder,
    item_id: note.item_id,
    is_pinned: note.is_pinned === 1 ? 1 : 0,
    created_at: note.created_at,
    updated_at: note.updated_at,
    tags: note.tags,
    item_title: note.item_title,
    item_author: note.item_author,
  };
}

function upsertNoteInList<T extends { id: string; is_pinned: number; updated_at: string }>(
  list: T[] | undefined,
  note: T,
): T[] | undefined {
  if (!list) return list;
  const next = list.filter((entry) => entry.id !== note.id);
  next.push(note);
  next.sort(compareNotesByOrder);
  return next;
}

function shallowEqualTags(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areMetaVisibleFieldsEqual(prev: NoteMetaWithItem, next: NoteMetaWithItem): boolean {
  return (
    prev.is_pinned === next.is_pinned &&
    prev.title === next.title &&
    prev.snippet === next.snippet &&
    prev.folder === next.folder &&
    prev.item_id === next.item_id &&
    prev.item_title === next.item_title &&
    prev.item_author === next.item_author &&
    prev.updated_at.slice(0, 10) === next.updated_at.slice(0, 10) &&
    shallowEqualTags(prev.tags, next.tags)
  );
}

function hasWikilinkDelimiters(text: string | undefined): boolean {
  return Boolean(text && (text.includes('[[') || text.includes(']]')));
}

function patchNoteListInPlace<T extends { id: string; is_pinned: number; updated_at: string }>(
  list: T[] | undefined,
  updated: T,
  isUnchanged?: (prev: T, next: T) => boolean,
): T[] | undefined {
  if (!list) return list;
  const idx = list.findIndex((entry) => entry.id === updated.id);
  if (idx < 0) return list;

  const prev = list[idx]!;
  const prevNeighbor = idx > 0 ? list[idx - 1] : undefined;
  const nextNeighbor = idx < list.length - 1 ? list[idx + 1] : undefined;
  const outOfOrder =
    (prev.is_pinned !== updated.is_pinned || prev.updated_at !== updated.updated_at) &&
    ((prevNeighbor !== undefined && compareNotesByOrder(prevNeighbor, updated) > 0) ||
      (nextNeighbor !== undefined && compareNotesByOrder(updated, nextNeighbor) > 0));

  if (!outOfOrder && isUnchanged?.(prev, updated)) {
    return list;
  }

  const next = list.slice();
  next[idx] = updated;
  if (outOfOrder) {
    next.sort(compareNotesByOrder);
  }

  return next;
}

export function useNotesMetaList(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.notesMeta,
    queryFn: listNotesMeta,
    enabled: tauriActive && enabled,
  });
}

export function useNotesList(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.notes,
    queryFn: listNotesWithItems,
    enabled: tauriActive && enabled,
  });
}

export function useNoteDetail(id: string | null) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.noteDetail(id ?? ''),
    queryFn: () => (id ? getNoteById(id) : Promise.resolve(null)),
    enabled: Boolean(tauriActive && id),
  });
}

export function useNoteBacklinks(noteId: string | null, title: string) {
  const tauriActive = isTauriRuntime();
  const trimmedTitle = title.trim();
  return useQuery({
    queryKey: queryKeys.noteBacklinks(noteId ?? '', trimmedTitle),
    queryFn: () =>
      noteId !== null && trimmedTitle
        ? listNoteBacklinks(noteId, trimmedTitle)
        : Promise.resolve([]),
    enabled: Boolean(tauriActive && noteId !== null && trimmedTitle),
  });
}

export function useItemNotesCount(itemId: string | null | undefined) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.itemNotesCount(itemId ?? ''),
    queryFn: () => (itemId ? countNotesByItem(itemId) : Promise.resolve(0)),
    enabled: Boolean(tauriActive && itemId),
  });
}

export function useItemNotes(itemId: string | null | undefined, enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.itemNotes(itemId ?? ''),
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
    queryKey: queryKeys.searchNotesFts(normalized, folder, itemId, unlinkedOnly, limit),
    queryFn: () => searchNotesFts(query, { folder, itemId, unlinkedOnly, limit }),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: normalized.length > 0 ? keepPreviousData : undefined,
    gcTime: FTS_GC_TIME,
  });
}

export function useCreateNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateNoteInput) => createNote(input),
    onSuccess: (createdNote, variables) => {
      if (createdNote) {
        const meta = toNoteMeta(createdNote);
        queryClient.setQueryData<NoteMetaWithItem[]>(queryKeys.notesMeta, (prev) =>
          upsertNoteInList(prev, meta),
        );
        queryClient.setQueryData<NoteWithItem[]>(queryKeys.notes, (prev) =>
          upsertNoteInList(prev, createdNote),
        );
        queryClient.setQueryData<NoteWithItem | null>(
          queryKeys.noteDetail(createdNote.id),
          createdNote,
        );
        if (createdNote.item_id) {
          queryClient.setQueryData<NoteWithItem[]>(
            queryKeys.itemNotes(createdNote.item_id),
            (prev) => upsertNoteInList(prev, createdNote),
          );
          queryClient.setQueryData<number>(queryKeys.itemNotesCount(createdNote.item_id), (prev) =>
            typeof prev === 'number' ? prev + 1 : prev,
          );
        }

        const tasks: Array<Promise<unknown>> = [
          queryClient.invalidateQueries({
            queryKey: queryKeys.navCountsRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.activityStatsRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.searchNotesFtsRoot,
            refetchType: 'active',
          }),
        ];
        if (hasWikilinkDelimiters(createdNote.content)) {
          tasks.push(
            queryClient.invalidateQueries({
              queryKey: queryKeys.noteBacklinksRoot,
            }),
          );
        }
        void Promise.all(tasks);
        return;
      }

      const targetItemId = variables.item_id ?? null;
      const tasks: Array<Promise<unknown>> = [
        invalidateNoteMutation(queryClient, {
          includeCounts: true,
        }),
      ];
      if (targetItemId) {
        tasks.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.itemNotes(targetItemId),
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.itemNotesCount(targetItemId),
          }),
        );
      }
      void Promise.all(tasks);
    },
  });
}

export function useUpdateNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateNoteInput }) => updateNote(id, patch),
    onSuccess: (updatedNote, variables) => {
      const invalidations: Array<Promise<unknown>> = [
        queryClient.invalidateQueries({
          queryKey: queryKeys.searchNotesFtsRoot,
          refetchType: 'active',
        }),
      ];

      if (updatedNote) {
        const prevDetail = queryClient.getQueryData<NoteWithItem | null>(
          queryKeys.noteDetail(updatedNote.id),
        );
        const meta = toNoteMeta(updatedNote);
        queryClient.setQueryData<NoteMetaWithItem[]>(queryKeys.notesMeta, (prev) =>
          patchNoteListInPlace(prev, meta, areMetaVisibleFieldsEqual),
        );
        queryClient.setQueryData<NoteWithItem[]>(queryKeys.notes, (prev) =>
          patchNoteListInPlace(prev, updatedNote),
        );
        queryClient.setQueryData<NoteWithItem | null>(
          queryKeys.noteDetail(updatedNote.id),
          updatedNote,
        );

        const titleChanged = variables.patch.title !== undefined;
        const contentTouchedLinks =
          variables.patch.content !== undefined &&
          (hasWikilinkDelimiters(variables.patch.content) ||
            (prevDetail !== undefined && prevDetail !== null
              ? hasWikilinkDelimiters(prevDetail.content)
              : true));

        if (titleChanged || contentTouchedLinks) {
          invalidations.push(
            queryClient.invalidateQueries({
              queryKey: queryKeys.noteBacklinksRoot,
            }),
          );
        } else if (variables.patch.content !== undefined) {
          invalidations.push(
            queryClient.invalidateQueries({
              queryKey: queryKeys.noteBacklinksRoot,
              refetchType: 'none',
            }),
          );
        }

        if (variables.patch.item_id !== undefined) {
          invalidations.push(
            queryClient.invalidateQueries({
              queryKey: queryKeys.itemNotesRoot,
            }),
            queryClient.invalidateQueries({
              queryKey: queryKeys.itemNotesCountRoot,
            }),
          );
        } else if (updatedNote.item_id) {
          queryClient.setQueryData<NoteWithItem[]>(
            queryKeys.itemNotes(updatedNote.item_id),
            (prev) => patchNoteListInPlace(prev, updatedNote),
          );
        }
      } else {
        invalidations.push(invalidateNoteMutation(queryClient, { noteId: variables.id }));
      }

      void Promise.all(invalidations);
    },
  });
}

export function useDeleteNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteNote(id),
    onSuccess: (_data, id) => {
      useReaderWorkspaceStore.getState().pruneDeletedNote(id);
      queryClient.removeQueries({ queryKey: queryKeys.noteDetail(id) });
      void invalidateNoteMutation(queryClient, { includeCounts: true });
    },
  });
}
