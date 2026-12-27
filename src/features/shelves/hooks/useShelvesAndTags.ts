import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauriRuntime } from '@/ipc/client';
import {
  invalidateShelfMembership,
  invalidateShelfMutation,
  invalidateTagMembership,
  invalidateTagMutation,
} from '@/query/invalidations';
import { queryKeys } from '@/query/keys';
import {
  assignItemToShelf,
  createShelf,
  deleteShelf,
  listShelvesWithCounts,
  removeItemFromShelf,
  updateShelf,
} from '@/services/shelfRepository';
import {
  assignTagToItem,
  createTag,
  deleteTag,
  listTagsWithCounts,
  removeTagFromItem,
  updateTag,
} from '@/services/tagRepository';
import { useNavigationStore } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import type {
  CreateShelfInput,
  CreateTagInput,
  LibraryItemWithRelations,
  LibraryViewSnapshotPayload,
  ShelfWithCount,
  TagWithCount,
  UpdateShelfInput,
  UpdateTagInput,
} from '@/types/domain';

function patchItemRelationInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  itemId: string,
  field: 'shelf_ids' | 'tag_ids',
  relationId: string,
  assigned: boolean,
): void {
  const apply = (ids: string[]): string[] => {
    if (assigned) {
      return ids.includes(relationId) ? ids.filter((id) => id !== relationId) : ids;
    }
    return ids.includes(relationId) ? ids : [...ids, relationId];
  };

  queryClient.setQueryData<LibraryItemWithRelations | null>(
    queryKeys.itemDetail(itemId),
    (prev) => {
      if (!prev) return prev;
      const nextIds = apply(prev[field]);
      return nextIds === prev[field] ? prev : { ...prev, [field]: nextIds };
    },
  );

  queryClient.setQueriesData<LibraryItemWithRelations[]>(
    { queryKey: queryKeys.itemsRoot },
    (prev) => {
      if (!prev) return prev;
      let changed = false;
      const next = prev.map((entry) => {
        if (entry.id !== itemId) return entry;
        const nextIds = apply(entry[field]);
        if (nextIds === entry[field]) return entry;
        changed = true;
        return { ...entry, [field]: nextIds };
      });
      return changed ? next : prev;
    },
  );

  queryClient.setQueriesData<LibraryViewSnapshotPayload>(
    { queryKey: queryKeys.libraryViewSnapshotRoot },
    (prev) => {
      if (!prev) return prev;
      let changed = false;
      const nextItems = prev.items.map((entry) => {
        if (entry.id !== itemId) return entry;
        const nextIds = apply(entry[field]);
        if (nextIds === entry[field]) return entry;
        changed = true;
        return { ...entry, [field]: nextIds };
      });
      return changed ? { ...prev, items: nextItems } : prev;
    },
  );
}

export function useShelves(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.shelves,
    queryFn: async () => {
      const shelves = await listShelvesWithCounts();
      usePreferencesStore
        .getState()
        .pruneExpandedShelfIds(shelves.map((s) => s.id));
      return shelves;
    },
    enabled: tauriActive && enabled,
  });
}

export function useTags(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.tags,
    queryFn: listTagsWithCounts,
    enabled: tauriActive && enabled,
  });
}

export function useCreateShelf() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateShelfInput) => createShelf(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.shelves });
    },
  });
}

export function useUpdateShelf() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateShelfInput }) =>
      updateShelf(id, patch),
    onSuccess: () => {
      void invalidateShelfMutation(queryClient);
    },
  });
}

export function useDeleteShelf() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteShelf(id),
    onSuccess: (_data, id) => {
      usePreferencesStore.getState().removeExpandedShelfId(id);
      const navState = useNavigationStore.getState();
      if (
        typeof navState.activeSection === 'object' &&
        navState.activeSection.kind === 'shelf' &&
        navState.activeSection.shelfId === id
      ) {
        navState.navigate('all');
      }
      void invalidateShelfMutation(queryClient, { deletedShelf: true });
    },
  });
}

export function useToggleItemShelf() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      itemId,
      shelfId,
      assigned,
    }: {
      itemId: string;
      shelfId: string;
      assigned: boolean;
    }) =>
      assigned
        ? removeItemFromShelf(itemId, shelfId)
        : assignItemToShelf(itemId, shelfId),
    onMutate: async ({ itemId, shelfId, assigned }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: queryKeys.itemDetail(itemId) }),
        queryClient.cancelQueries({ queryKey: queryKeys.itemsRoot }),
        queryClient.cancelQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
        queryClient.cancelQueries({ queryKey: queryKeys.shelves }),
      ]);

      const previousDetail = queryClient.getQueryData<
        LibraryItemWithRelations | null
      >(queryKeys.itemDetail(itemId));
      const previousLists = queryClient.getQueriesData<
        LibraryItemWithRelations[]
      >({ queryKey: queryKeys.itemsRoot });
      const previousSnapshots = queryClient.getQueriesData<
        LibraryViewSnapshotPayload
      >({ queryKey: queryKeys.libraryViewSnapshotRoot });
      const previousShelves = queryClient.getQueryData<ShelfWithCount[]>(
        queryKeys.shelves,
      );

      patchItemRelationInCaches(
        queryClient,
        itemId,
        'shelf_ids',
        shelfId,
        assigned,
      );

      const delta = assigned ? -1 : 1;
      queryClient.setQueryData<ShelfWithCount[]>(queryKeys.shelves, (prev) => {
        if (!prev) return prev;
        let changed = false;
        const next = prev.map((shelf) => {
          if (shelf.id !== shelfId) return shelf;
          changed = true;
          return {
            ...shelf,
            direct_item_count: Math.max(0, shelf.direct_item_count + delta),
            item_count: Math.max(0, shelf.item_count + delta),
          };
        });
        return changed ? next : prev;
      });

      return { previousDetail, previousLists, previousSnapshots, previousShelves };
    },
    onError: (_error, variables, context) => {
      if (!context) return;
      if (context.previousDetail !== undefined) {
        queryClient.setQueryData(
          queryKeys.itemDetail(variables.itemId),
          context.previousDetail,
        );
      }
      for (const [key, data] of context.previousLists) {
        queryClient.setQueryData(key, data);
      }
      for (const [key, data] of context.previousSnapshots) {
        queryClient.setQueryData(key, data);
      }
      if (context.previousShelves !== undefined) {
        queryClient.setQueryData(queryKeys.shelves, context.previousShelves);
      }
    },
    onSuccess: (_data, variables) => {
      void invalidateShelfMembership(queryClient, variables.itemId);
    },
  });
}

export function useCreateTag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTagInput) => createTag(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.tags });
    },
  });
}

export function useUpdateTag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateTagInput }) =>
      updateTag(id, patch),
    onSuccess: () => {
      void invalidateTagMutation(queryClient);
    },
  });
}

export function useDeleteTag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteTag(id),
    onSuccess: (_data, id) => {
      const navState = useNavigationStore.getState();
      if (
        typeof navState.activeSection === 'object' &&
        navState.activeSection.kind === 'tag' &&
        navState.activeSection.tagId === id
      ) {
        navState.navigate('all');
      }
      void invalidateTagMutation(queryClient, { deletedTag: true });
    },
  });
}

export function useToggleItemTag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      itemId,
      tagId,
      assigned,
    }: {
      itemId: string;
      tagId: string;
      assigned: boolean;
    }) =>
      assigned
        ? removeTagFromItem(itemId, tagId)
        : assignTagToItem(itemId, tagId),
    onMutate: async ({ itemId, tagId, assigned }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: queryKeys.itemDetail(itemId) }),
        queryClient.cancelQueries({ queryKey: queryKeys.itemsRoot }),
        queryClient.cancelQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
        queryClient.cancelQueries({ queryKey: queryKeys.tags }),
      ]);

      const previousDetail = queryClient.getQueryData<
        LibraryItemWithRelations | null
      >(queryKeys.itemDetail(itemId));
      const previousLists = queryClient.getQueriesData<
        LibraryItemWithRelations[]
      >({ queryKey: queryKeys.itemsRoot });
      const previousSnapshots = queryClient.getQueriesData<
        LibraryViewSnapshotPayload
      >({ queryKey: queryKeys.libraryViewSnapshotRoot });
      const previousTags = queryClient.getQueryData<TagWithCount[]>(
        queryKeys.tags,
      );

      patchItemRelationInCaches(
        queryClient,
        itemId,
        'tag_ids',
        tagId,
        assigned,
      );

      const delta = assigned ? -1 : 1;
      queryClient.setQueryData<TagWithCount[]>(queryKeys.tags, (prev) => {
        if (!prev) return prev;
        let changed = false;
        const next = prev.map((tag) => {
          if (tag.id !== tagId) return tag;
          changed = true;
          return {
            ...tag,
            item_count: Math.max(0, tag.item_count + delta),
          };
        });
        return changed ? next : prev;
      });

      return { previousDetail, previousLists, previousSnapshots, previousTags };
    },
    onError: (_error, variables, context) => {
      if (!context) return;
      if (context.previousDetail !== undefined) {
        queryClient.setQueryData(
          queryKeys.itemDetail(variables.itemId),
          context.previousDetail,
        );
      }
      for (const [key, data] of context.previousLists) {
        queryClient.setQueryData(key, data);
      }
      for (const [key, data] of context.previousSnapshots) {
        queryClient.setQueryData(key, data);
      }
      if (context.previousTags !== undefined) {
        queryClient.setQueryData(queryKeys.tags, context.previousTags);
      }
    },
    onSuccess: (_data, variables) => {
      void invalidateTagMembership(queryClient, variables.itemId);
    },
  });
}
