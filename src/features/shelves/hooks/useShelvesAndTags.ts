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
  UpdateShelfInput,
  UpdateTagInput,
} from '@/types/domain';

export function useShelves() {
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
    enabled: tauriActive,
  });
}

export function useTags() {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.tags,
    queryFn: listTagsWithCounts,
    enabled: tauriActive,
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
    onSuccess: (_data, variables) => {
      void invalidateTagMembership(queryClient, variables.itemId);
    },
  });
}
