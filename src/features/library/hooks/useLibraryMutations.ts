import { useMutation, useQueryClient } from '@tanstack/react-query';
import { bumpCoverNonce } from '@/features/library/hooks/useAssetUrl';
import {
  findCachedItemById,
  patchItemInCaches,
} from '@/features/library/hooks/useLibraryQueries';
import {
  invalidateItemsBulkStatus,
  invalidateItemsDelete,
  invalidateShelfMembership,
} from '@/query/invalidations';
import { queryKeys } from '@/query/keys';
import { removeBooksFromQueue } from '@/services/bookIndexingService';
import {
  bulkUpdateItemsStatus,
  createItem,
  saveReadingProgress,
  updateItem,
} from '@/services/bookRepository';
import {
  bulkAssignItemsToShelf,
  bulkRemoveItemsFromShelf,
} from '@/services/shelfRepository';
import { useNavigationStore } from '@/store/navigationStore';
import { usePomodoroSessionStore } from '@/store/pomodoroSessionStore';
import { useReaderWorkspaceStore } from '@/store/readerWorkspaceStore';
import { useSelectionStore } from '@/store/selectionStore';
import type {
  CreateItemInput,
  ItemStatus,
  LibraryItem,
  LibraryItemWithRelations,
  SaveReadingProgressInput,
  UpdateItemInput,
} from '@/types/domain';

function cleanupStoresAfterItemDeletion(deletedIds: readonly string[]): void {
  if (deletedIds.length === 0) return;
  removeBooksFromQueue(deletedIds);
  usePomodoroSessionStore.getState().clearDeletedBooks(deletedIds);
  useSelectionStore.getState().pruneSelection(deletedIds);

  const workspace = useReaderWorkspaceStore.getState();
  workspace.pruneDeletedItems(deletedIds);

  const navState = useNavigationStore.getState();
  if (navState.selectedItemId && deletedIds.includes(navState.selectedItemId)) {
    navState.setSelectedItemId(null);
  }
  if (
    navState.coverEditorItemId &&
    deletedIds.includes(navState.coverEditorItemId)
  ) {
    navState.setCoverEditorItemId(null);
  }
  if (navState.readerTarget) {
    const nextWorkspace = useReaderWorkspaceStore.getState();
    const activeTab =
      nextWorkspace.tabs.find((t) => t.id === nextWorkspace.activeTabId) ??
      nextWorkspace.tabs[0];
    if (!activeTab) {
      navState.closeReader();
    } else if (deletedIds.includes(navState.readerTarget.itemId)) {
      useNavigationStore.setState({
        readerTarget: { itemId: activeTab.itemId },
      });
    }
  }
}

export function useCreateItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateItemInput) => createItem(input),
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.readingStats }),
        queryClient.invalidateQueries({ queryKey: queryKeys.activityStatsRoot }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.pomodoroBookOptions,
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.searchBookOptions }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.searchFtsRoot,
          refetchType: 'active',
        }),
      ]);
    },
  });
}

export function useUpdateItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateItemInput }) =>
      updateItem(id, patch),
    onSuccess: (updated, variables) => {
      if (updated) {
        patchItemInCaches(queryClient, updated);
      }

      const patch = variables.patch;
      if (patch.title !== undefined && updated) {
        usePomodoroSessionStore
          .getState()
          .syncBookTitle(updated.id, updated.title);
      }

      const hasTitleOrAuthor =
        patch.title !== undefined || patch.author !== undefined;
      const hasType = patch.type !== undefined;
      const hasStatus = patch.status !== undefined;
      const hasFavorite = patch.is_favorite !== undefined;
      const hasRating = patch.rating !== undefined;
      const hasPublicationYear = patch.publication_year !== undefined;
      const hasFinishedAt = patch.finished_at !== undefined;
      const hasNotes = patch.notes !== undefined;
      const hasPages =
        patch.page_count !== undefined || patch.current_page !== undefined;
      const hasLastOpened = patch.last_opened_at !== undefined;
      const hasCover =
        patch.cover_path !== undefined || patch.cover_preset !== undefined;

      const invalidations: Array<Promise<void>> = [];

      if (
        hasTitleOrAuthor ||
        hasType ||
        hasStatus ||
        hasFavorite ||
        hasRating ||
        hasPublicationYear ||
        hasLastOpened
      ) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
        );
      }
      if (hasType || hasStatus || hasFavorite || hasLastOpened) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.statusCountsRoot,
          }),
        );
      }
      if (hasStatus || hasFavorite || hasLastOpened) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
        );
      }
      if (hasTitleOrAuthor || hasNotes) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.searchFtsRoot,
            refetchType: 'active',
          }),
        );
      }
      if (hasTitleOrAuthor || hasType) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.highlights }),
          queryClient.invalidateQueries({ queryKey: queryKeys.bookmarks }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.searchBookmarksFtsRoot,
            refetchType: 'active',
          }),
        );
      }
      if (hasTitleOrAuthor) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.notesMeta }),
          queryClient.invalidateQueries({ queryKey: queryKeys.notes }),
          queryClient.invalidateQueries({ queryKey: queryKeys.noteDetailRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.itemNotesRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.studyStatsRoot }),
        );
      }
      if (hasTitleOrAuthor || hasStatus) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.pomodoroBookOptions,
          }),
        );
      }
      if (hasStatus || hasFinishedAt) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.activityStatsRoot,
          }),
        );
      }
      if (
        hasTitleOrAuthor ||
        hasType ||
        hasStatus ||
        hasFinishedAt ||
        hasPages ||
        hasLastOpened ||
        hasCover
      ) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.readingStats }),
        );
      }
      if (hasCover) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
            refetchType: 'none',
          }),
        );
      }

      if (!updated) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.itemDetail(variables.id),
          }),
        );
      }

      if (hasTitleOrAuthor) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.flashcardsRoot }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.dueFlashcardsRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.searchBookOptions,
          }),
        );
      } else if (hasType) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.searchBookOptions,
          }),
        );
      }

      if (invalidations.length > 0) {
        void Promise.all(invalidations);
      }
    },
  });
}

export function useDeleteItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { deleteItemAndFiles } = await import('@/services/importService');
      return deleteItemAndFiles(id);
    },
    onSuccess: (_data, id) => {
      cleanupStoresAfterItemDeletion([id]);
      void invalidateItemsDelete(queryClient);
    },
  });
}

export function useBulkUpdateItemsStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, status }: { ids: string[]; status: ItemStatus }) =>
      bulkUpdateItemsStatus(ids, status),
    onSuccess: () => {
      void invalidateItemsBulkStatus(queryClient);
    },
  });
}

export function useBulkAssignItemsToShelf() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemIds, shelfId }: { itemIds: string[]; shelfId: string }) =>
      bulkAssignItemsToShelf(itemIds, shelfId),
    onSuccess: () => {
      void invalidateShelfMembership(queryClient);
    },
  });
}

export function useBulkRemoveItemsFromShelf() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemIds, shelfId }: { itemIds: string[]; shelfId: string }) =>
      bulkRemoveItemsFromShelf(itemIds, shelfId),
    onSuccess: () => {
      void invalidateShelfMembership(queryClient);
    },
  });
}

export function useBulkDeleteItems() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ids: string[]) => {
      const { bulkDeleteItemsAndFiles } = await import(
        '@/services/importService'
      );
      return bulkDeleteItemsAndFiles(ids);
    },
    onSuccess: (_data, ids) => {
      cleanupStoresAfterItemDeletion(ids);
      void invalidateItemsDelete(queryClient);
    },
  });
}

export function useToggleItemFavorite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isFavorite }: { id: string; isFavorite: boolean }) =>
      updateItem(id, { is_favorite: isFavorite ? 1 : 0 }),
    onMutate: async ({ id, isFavorite }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: queryKeys.itemsRoot }),
        queryClient.cancelQueries({ queryKey: queryKeys.itemDetail(id) }),
      ]);

      const previousLists = queryClient.getQueriesData<
        LibraryItemWithRelations[]
      >({ queryKey: queryKeys.itemsRoot });
      const previousDetail = queryClient.getQueryData<
        LibraryItemWithRelations | null
      >(queryKeys.itemDetail(id));

      const nextFavorite = isFavorite ? 1 : 0;

      queryClient.setQueryData<LibraryItemWithRelations | null>(
        queryKeys.itemDetail(id),
        (prev) => (prev ? { ...prev, is_favorite: nextFavorite } : prev),
      );
      queryClient.setQueriesData<LibraryItemWithRelations[]>(
        { queryKey: queryKeys.itemsRoot },
        (prev) => {
          if (!prev) return prev;
          let changed = false;
          const next = prev.map((entry) => {
            if (entry.id !== id) return entry;
            changed = true;
            return { ...entry, is_favorite: nextFavorite };
          });
          return changed ? next : prev;
        },
      );

      return { previousLists, previousDetail };
    },
    onError: (_error, variables, context) => {
      if (!context) return;
      for (const [queryKey, data] of context.previousLists) {
        queryClient.setQueryData(queryKey, data);
      }
      if (context.previousDetail !== undefined) {
        queryClient.setQueryData(
          queryKeys.itemDetail(variables.id),
          context.previousDetail,
        );
      }
    },
    onSuccess: (updated) => {
      if (updated) {
        patchItemInCaches(queryClient, updated);
      }
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
      ]);
    },
  });
}

export function useRegenerateItemCover() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (item: LibraryItem) => {
      const { regenerateItemCover } = await import('@/services/importService');
      return regenerateItemCover(item);
    },
    onSuccess: (updated, item) => {
      bumpCoverNonce(updated?.cover_path ?? item.cover_path);
      if (updated) {
        patchItemInCaches(queryClient, updated);
        void Promise.all([
          queryClient.invalidateQueries({
            queryKey: queryKeys.readingStats,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
            refetchType: 'none',
          }),
        ]);
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.itemDetail(item.id),
          }),
        ]);
      }
    },
  });
}

export function useSaveCustomItemCover() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      item,
      webpBytes,
    }: {
      item: LibraryItem;
      webpBytes: Uint8Array;
    }) => {
      const { saveCustomItemCover } = await import('@/services/importService');
      return saveCustomItemCover(item, webpBytes);
    },
    onSuccess: (updated, { item }) => {
      bumpCoverNonce(updated?.cover_path ?? item.cover_path);
      if (updated) {
        patchItemInCaches(queryClient, updated);
        void Promise.all([
          queryClient.invalidateQueries({
            queryKey: queryKeys.readingStats,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
            refetchType: 'none',
          }),
        ]);
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.itemDetail(item.id),
          }),
        ]);
      }
    },
  });
}

export function useApplyItemCoverPreset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      item,
      coverPreset,
    }: {
      item: LibraryItem;
      coverPreset: string | null;
    }) => {
      const { applyItemCoverPreset } = await import('@/services/importService');
      return applyItemCoverPreset(item, coverPreset);
    },
    onSuccess: (updated, { item }) => {
      bumpCoverNonce(item.cover_path);
      if (updated) {
        patchItemInCaches(queryClient, updated);
        void Promise.all([
          queryClient.invalidateQueries({
            queryKey: queryKeys.readingStats,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
            refetchType: 'none',
          }),
        ]);
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.itemDetail(item.id),
          }),
        ]);
      }
    },
  });
}

export function useClearItemCover() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (item: LibraryItem) => {
      const { clearItemCover } = await import('@/services/importService');
      return clearItemCover(item);
    },
    onSuccess: (updated, item) => {
      bumpCoverNonce(item.cover_path);
      if (updated) {
        patchItemInCaches(queryClient, updated);
        void Promise.all([
          queryClient.invalidateQueries({
            queryKey: queryKeys.readingStats,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
            refetchType: 'none',
          }),
        ]);
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.itemDetail(item.id),
          }),
        ]);
      }
    },
  });
}

export function useOpenBookExternally() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (item: LibraryItem) => {
      const { openBookExternally } = await import('@/services/importService');
      return openBookExternally(item);
    },
    onSuccess: (_data, item) => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.itemDetail(item.id),
        }),
      ]);
    },
  });
}

export function useRevealBookInExplorer() {
  return useMutation({
    mutationFn: async (item: LibraryItem) => {
      const { revealBookInExplorer } = await import('@/services/importService');
      return revealBookInExplorer(item);
    },
  });
}

export function useSaveReadingProgress() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveReadingProgressInput) => saveReadingProgress(input),
    onSuccess: (updated, variables) => {
      const previous = findCachedItemById(queryClient, variables.itemId);

      if (updated) {
        patchItemInCaches(queryClient, updated);
      }

      const statusChanged =
        !previous || !updated || previous.status !== updated.status;
      const newlyOpened =
        !previous ||
        !updated ||
        (previous.last_opened_at === null && updated.last_opened_at !== null);

      const invalidations: Array<Promise<void>> = [
        queryClient.invalidateQueries({
          queryKey: queryKeys.readingStats,
          refetchType: 'none',
        }),
      ];

      if (statusChanged || newlyOpened) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.statusCountsRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.pomodoroBookOptions,
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.activityStatsRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.itemsRoot,
            refetchType: 'active',
          }),
        );
      }

      void Promise.all(invalidations);
    },
  });
}
