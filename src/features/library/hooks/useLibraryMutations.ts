import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { bumpCoverNonce } from '@/features/library/hooks/useAssetUrl';
import {
  findCachedItemById,
  patchItemInCaches,
  patchNavCountsDelta,
} from '@/features/library/hooks/useLibraryQueries';
import {
  invalidateItemsBulkStatus,
  invalidateItemsDelete,
  invalidateShelfMembership,
} from '@/query/invalidations';
import { queryKeys } from '@/query/keys';
import { clearEpubChapterCache } from '@/features/reader/lib/epubChapterCache';
import { removeBooksFromQueue } from '@/services/bookIndexingService';
import {
  bulkUpdateItemsStatus,
  createItem,
  saveReadingProgress,
  updateItem,
} from '@/services/bookRepository';
import { bulkAssignItemsToShelf, bulkRemoveItemsFromShelf } from '@/services/shelfRepository';
import { useNavigationStore } from '@/store/navigationStore';
import { usePomodoroSessionStore } from '@/store/pomodoroSessionStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useReaderWorkspaceStore } from '@/store/readerWorkspaceStore';
import { useSelectionStore } from '@/store/selectionStore';
import type {
  CreateItemInput,
  ItemStatus,
  LibraryItem,
  LibraryItemWithRelations,
  LibraryViewSnapshotPayload,
  NavigationCounts,
  SaveReadingProgressInput,
  UpdateItemInput,
} from '@/types/domain';

interface LibraryItemCacheSnapshot {
  previousLists: Array<[readonly unknown[], LibraryItemWithRelations[] | undefined]>;
  previousSnapshots: Array<[readonly unknown[], LibraryViewSnapshotPayload | undefined]>;
  previousDetail: LibraryItemWithRelations | null | undefined;
  previousNavCounts: Array<[readonly unknown[], NavigationCounts | undefined]>;
  previousStatusCounts: Array<[readonly unknown[], Record<ItemStatus | 'all', number> | undefined]>;
}

function captureItemCacheSnapshot(queryClient: QueryClient, id: string): LibraryItemCacheSnapshot {
  return {
    previousLists: queryClient.getQueriesData<LibraryItemWithRelations[]>({
      queryKey: queryKeys.itemsRoot,
    }),
    previousSnapshots: queryClient.getQueriesData<LibraryViewSnapshotPayload>({
      queryKey: queryKeys.libraryViewSnapshotRoot,
    }),
    previousDetail: queryClient.getQueryData<LibraryItemWithRelations | null>(
      queryKeys.itemDetail(id),
    ),
    previousNavCounts: queryClient.getQueriesData<NavigationCounts>({
      queryKey: queryKeys.navCountsRoot,
    }),
    previousStatusCounts: queryClient.getQueriesData<Record<ItemStatus | 'all', number>>({
      queryKey: queryKeys.statusCountsRoot,
    }),
  };
}

function restoreItemCacheSnapshot(
  queryClient: QueryClient,
  id: string,
  snapshot: LibraryItemCacheSnapshot,
): void {
  for (const [queryKey, data] of snapshot.previousLists) {
    queryClient.setQueryData(queryKey, data);
  }
  for (const [queryKey, data] of snapshot.previousSnapshots) {
    queryClient.setQueryData(queryKey, data);
  }
  if (snapshot.previousDetail !== undefined) {
    queryClient.setQueryData(queryKeys.itemDetail(id), snapshot.previousDetail);
  }
  for (const [queryKey, data] of snapshot.previousNavCounts) {
    queryClient.setQueryData(queryKey, data);
  }
  for (const [queryKey, data] of snapshot.previousStatusCounts) {
    queryClient.setQueryData(queryKey, data);
  }
}

function patchStatusCountsDelta(
  queryClient: QueryClient,
  prevStatus: ItemStatus,
  nextStatus: ItemStatus,
): void {
  if (prevStatus === nextStatus) return;

  const updateMap = (prev: Record<ItemStatus | 'all', number>) => ({
    ...prev,
    [prevStatus]: Math.max(0, (prev[prevStatus] ?? 0) - 1),
    [nextStatus]: (prev[nextStatus] ?? 0) + 1,
  });

  queryClient.setQueriesData<Record<ItemStatus | 'all', number>>(
    { queryKey: queryKeys.statusCountsRoot },
    (prev) => (prev ? updateMap(prev) : prev),
  );
  queryClient.setQueriesData<LibraryViewSnapshotPayload>(
    { queryKey: queryKeys.libraryViewSnapshotRoot },
    (prev) => (prev ? { ...prev, counts_by_status: updateMap(prev.counts_by_status) } : prev),
  );
}

function isFavoritesViewQuery(query: { queryKey: readonly unknown[] }): boolean {
  return query.queryKey[2] === 'favorites';
}

function cleanupStoresAfterItemDeletion(
  deletedIds: readonly string[],
  deletedFilePaths?: readonly string[],
): void {
  if (deletedIds.length === 0) return;
  if (deletedFilePaths && deletedFilePaths.length > 0) {
    for (const filePath of deletedFilePaths) {
      clearEpubChapterCache(filePath);
    }
  } else {
    clearEpubChapterCache();
  }
  removeBooksFromQueue(deletedIds);
  usePomodoroSessionStore.getState().clearDeletedBooks(deletedIds);
  useSelectionStore.getState().pruneSelection(deletedIds);

  const workspace = useReaderWorkspaceStore.getState();
  workspace.pruneDeletedItems(deletedIds);

  const navState = useNavigationStore.getState();
  if (navState.selectedItemId && deletedIds.includes(navState.selectedItemId)) {
    navState.setSelectedItemId(null);
  }
  if (navState.coverEditorItemId && deletedIds.includes(navState.coverEditorItemId)) {
    navState.setCoverEditorItemId(null);
  }
  if (navState.readerTarget) {
    const nextWorkspace = useReaderWorkspaceStore.getState();
    const activeTab =
      nextWorkspace.tabs.find((t) => t.id === nextWorkspace.activeTabId) ?? nextWorkspace.tabs[0];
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
        queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.readingStats,
          refetchType: 'none',
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.activityStatsRoot,
          refetchType: 'none',
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.pomodoroBookOptions,
          refetchType: 'none',
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.searchBookOptions,
          refetchType: 'none',
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.searchFtsRoot,
          refetchType: 'none',
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.commandPaletteSearchRoot,
          refetchType: 'none',
        }),
      ]);
    },
  });
}

function isRatingDescQuery(query: { queryKey: readonly unknown[] }): boolean {
  return query.queryKey[5] === 'rating_desc';
}

export function useUpdateItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateItemInput }) => updateItem(id, patch),
    onMutate: async ({ id, patch }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: queryKeys.itemsRoot }),
        queryClient.cancelQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
        queryClient.cancelQueries({ queryKey: queryKeys.itemDetail(id) }),
      ]);

      const snapshot = captureItemCacheSnapshot(queryClient, id);
      const previous = findCachedItemById(queryClient, id);

      if (previous) {
        patchItemInCaches(queryClient, {
          ...previous,
          ...patch,
        });

        const navDelta: Partial<Record<keyof NavigationCounts, number>> = {};
        if (patch.is_favorite !== undefined && patch.is_favorite !== previous.is_favorite) {
          navDelta.favorites = patch.is_favorite === 1 ? 1 : -1;
        }
        if (patch.status !== undefined && patch.status !== previous.status) {
          if (previous.status === 'inbox') {
            navDelta.inbox = -1;
          } else if (patch.status === 'inbox') {
            navDelta.inbox = 1;
          }
          patchStatusCountsDelta(queryClient, previous.status, patch.status);
        }
        patchNavCountsDelta(queryClient, navDelta);
      }

      return { snapshot, previous };
    },
    onError: (_error, variables, context) => {
      if (!context) return;
      restoreItemCacheSnapshot(queryClient, variables.id, context.snapshot);
    },
    onSuccess: (updated, variables) => {
      if (updated) {
        patchItemInCaches(queryClient, updated);
      }

      const patch = variables.patch;
      if (patch.title !== undefined && updated) {
        usePomodoroSessionStore.getState().syncBookTitle(updated.id, updated.title);
      }

      const sortBy = usePreferencesStore.getState().sortBy;
      const hasTitleOrAuthor = patch.title !== undefined || patch.author !== undefined;
      const hasType = patch.type !== undefined;
      const hasStatus = patch.status !== undefined;
      const hasFavorite = patch.is_favorite !== undefined;
      const hasRating = patch.rating !== undefined;
      const hasPublicationYear = patch.publication_year !== undefined;
      const hasFinishedAt = patch.finished_at !== undefined;
      const hasNotes = patch.notes !== undefined;
      const hasPages = patch.page_count !== undefined || patch.current_page !== undefined;
      const hasLastOpened = patch.last_opened_at !== undefined;
      const hasCover = patch.cover_path !== undefined || patch.cover_preset !== undefined;

      const invalidations: Array<Promise<void>> = [];

      const shouldRefetchItems =
        hasTitleOrAuthor ||
        hasType ||
        hasStatus ||
        hasPublicationYear ||
        hasLastOpened ||
        (hasRating && sortBy === 'rating_desc');

      if (shouldRefetchItems) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
        );
      } else {
        if (hasFavorite) {
          invalidations.push(
            queryClient.invalidateQueries({
              queryKey: queryKeys.libraryViewSnapshotRoot,
              predicate: isFavoritesViewQuery,
            }),
            queryClient.invalidateQueries({
              queryKey: queryKeys.itemsRoot,
              predicate: isFavoritesViewQuery,
            }),
          );
        }
        if (hasRating && sortBy !== 'rating_desc') {
          invalidations.push(
            queryClient.invalidateQueries({
              queryKey: queryKeys.libraryViewSnapshotRoot,
              predicate: isRatingDescQuery,
              refetchType: 'none',
            }),
            queryClient.invalidateQueries({
              queryKey: queryKeys.itemsRoot,
              predicate: isRatingDescQuery,
              refetchType: 'none',
            }),
          );
        }
      }

      // Skip typeCounts / statusCounts refetches when only is_favorite or rating changes.
      if (hasType || hasStatus || hasLastOpened) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.statusCountsRoot,
          }),
        );
      }
      if (hasStatus || hasLastOpened) {
        invalidations.push(queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }));
      }
      if (hasTitleOrAuthor || hasNotes) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.searchFtsRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.commandPaletteSearchRoot,
            refetchType: 'none',
          }),
        );
      }
      if (hasTitleOrAuthor || hasType) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.highlights,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookmarks,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.searchBookmarksFtsRoot,
            refetchType: 'none',
          }),
        );
      }
      if (hasTitleOrAuthor) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.notesMeta,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.notes,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.noteDetailRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.itemNotesRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.studyStatsRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.flashcardsRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.dueFlashcardsRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.storageUsage,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.searchBookOptions,
            refetchType: 'none',
          }),
        );
      } else if (hasType) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.storageUsage,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.searchBookOptions,
            refetchType: 'none',
          }),
        );
      }
      if (hasTitleOrAuthor || hasStatus) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.pomodoroBookOptions,
            refetchType: 'none',
          }),
        );
      }
      if (hasStatus || hasFinishedAt) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.activityStatsRoot,
            refetchType: 'none',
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
          queryClient.invalidateQueries({
            queryKey: queryKeys.readingStats,
            refetchType: 'none',
          }),
        );
      }
      if (hasCover) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.bookContentSearchRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.storageUsage,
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
    onSuccess: (data, id) => {
      const filePaths = Array.isArray(data)
        ? data.map((row) => row.file_path).filter(Boolean)
        : undefined;
      cleanupStoresAfterItemDeletion([id], filePaths);
      void invalidateItemsDelete(queryClient, [id], useNavigationStore.getState().activeSection);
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
      const { bulkDeleteItemsAndFiles } = await import('@/services/importService');
      return bulkDeleteItemsAndFiles(ids);
    },
    onSuccess: (data, ids) => {
      const filePaths = Array.isArray(data)
        ? data.map((row) => row.file_path).filter(Boolean)
        : undefined;
      cleanupStoresAfterItemDeletion(ids, filePaths);
      void invalidateItemsDelete(queryClient, ids, useNavigationStore.getState().activeSection);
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
        queryClient.cancelQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
        queryClient.cancelQueries({ queryKey: queryKeys.itemDetail(id) }),
      ]);

      const snapshot = captureItemCacheSnapshot(queryClient, id);
      const previous = findCachedItemById(queryClient, id);
      const nextFavorite = isFavorite ? 1 : 0;

      if (previous) {
        patchItemInCaches(queryClient, {
          ...previous,
          is_favorite: nextFavorite,
        });
        if (previous.is_favorite !== nextFavorite) {
          patchNavCountsDelta(queryClient, {
            favorites: nextFavorite === 1 ? 1 : -1,
          });
        }
      } else {
        queryClient.setQueryData<LibraryItemWithRelations | null>(
          queryKeys.itemDetail(id),
          (prev) => (prev ? { ...prev, is_favorite: nextFavorite } : prev),
        );
      }

      return { snapshot };
    },
    onError: (_error, variables, context) => {
      if (!context) return;
      restoreItemCacheSnapshot(queryClient, variables.id, context.snapshot);
    },
    onSuccess: (updated) => {
      if (updated) {
        patchItemInCaches(queryClient, updated);
      }
      // Only refresh active favorites views; skip typeCounts/statusCounts completely.
      void Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.libraryViewSnapshotRoot,
          predicate: isFavoritesViewQuery,
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.itemsRoot,
          predicate: isFavoritesViewQuery,
        }),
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
          queryClient.invalidateQueries({
            queryKey: queryKeys.storageUsage,
            refetchType: 'none',
          }),
        ]);
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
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
    mutationFn: async ({ item, webpBytes }: { item: LibraryItem; webpBytes: Uint8Array }) => {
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
          queryClient.invalidateQueries({
            queryKey: queryKeys.storageUsage,
            refetchType: 'none',
          }),
        ]);
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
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
          queryClient.invalidateQueries({
            queryKey: queryKeys.storageUsage,
            refetchType: 'none',
          }),
        ]);
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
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
          queryClient.invalidateQueries({
            queryKey: queryKeys.storageUsage,
            refetchType: 'none',
          }),
        ]);
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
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
        queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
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

      const statusChanged = !previous || !updated || previous.status !== updated.status;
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
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.activityStatsRoot,
            refetchType: 'none',
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.libraryViewSnapshotRoot,
            refetchType: 'active',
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
