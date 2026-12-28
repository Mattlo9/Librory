import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/query/keys';
import type { LibraryItemWithRelations, LibraryViewSnapshotPayload } from '@/types/domain';

export function removeItemsFromCaches(
  queryClient: QueryClient,
  deletedIds: readonly string[],
): void {
  if (deletedIds.length === 0) return;
  const deletedSet = new Set(deletedIds);

  for (const id of deletedSet) {
    queryClient.removeQueries({ queryKey: queryKeys.itemDetail(id) });
    queryClient.removeQueries({ queryKey: queryKeys.itemHighlights(id) });
    queryClient.removeQueries({ queryKey: queryKeys.itemBookmarks(id) });
    queryClient.removeQueries({ queryKey: queryKeys.itemNotes(id) });
    queryClient.removeQueries({ queryKey: queryKeys.itemNotesCount(id) });
    queryClient.removeQueries({ queryKey: queryKeys.itemIndexStatus(id) });
  }

  queryClient.setQueriesData<LibraryItemWithRelations[]>(
    { queryKey: queryKeys.itemsRoot },
    (prev) => {
      if (!prev) return prev;
      let changed = false;
      const next = prev.filter((entry) => {
        if (deletedSet.has(entry.id)) {
          changed = true;
          return false;
        }
        return true;
      });
      return changed ? next : prev;
    },
  );

  queryClient.setQueriesData<LibraryViewSnapshotPayload>(
    { queryKey: queryKeys.libraryViewSnapshotRoot },
    (prev) => {
      if (!prev) return prev;
      let changed = false;
      const nextItems = prev.items.filter((entry) => {
        if (deletedSet.has(entry.id)) {
          changed = true;
          return false;
        }
        return true;
      });
      return changed ? { ...prev, items: nextItems } : prev;
    },
  );
}

export function invalidateBookImport(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.shelves }),
    queryClient.invalidateQueries({ queryKey: queryKeys.hasSample }),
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
      queryKey: queryKeys.bookIndexSummary,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchBookOptions,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.commandPaletteSearchRoot,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.storageUsage,
      refetchType: 'none',
    }),
  ]);
}

export function invalidateItemsDelete(
  queryClient: QueryClient,
  deletedIds?: readonly string[],
  activeSection?: unknown,
): Promise<void[]> {
  if (deletedIds && deletedIds.length > 0) {
    removeItemsFromCaches(queryClient, deletedIds);
  }

  const refFor = (section: string): 'active' | 'none' =>
    activeSection === section ? 'active' : 'none';

  return Promise.all([
    // Active library aggregates & views
    queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.shelves }),
    queryClient.invalidateQueries({ queryKey: queryKeys.tags }),
    queryClient.invalidateQueries({ queryKey: queryKeys.hasSample }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.storageUsage,
      refetchType: 'none',
    }),
    // Stale-on-visit for unmounted secondary tabs; active refetch only for the currently mounted view.
    queryClient.invalidateQueries({
      queryKey: queryKeys.readingStats,
      refetchType: refFor('stats'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.activityStatsRoot,
      refetchType: refFor('stats'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.studyStatsRoot,
      refetchType: refFor('stats'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.pomodoroBookOptions,
      refetchType: refFor('review'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchBookOptions,
      refetchType: refFor('search'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.bookIndexSummary,
      refetchType: refFor('search'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.bookContentSearchRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchFtsRoot,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.commandPaletteSearchRoot,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.highlights,
      refetchType: refFor('highlights'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchHighlightsFtsRoot,
      refetchType: refFor('highlights'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.bookmarks,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchBookmarksFtsRoot,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.notesMeta,
      refetchType: refFor('notes'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.notes,
      refetchType: refFor('notes'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.noteDetailRoot,
      refetchType: refFor('notes'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.noteBacklinksRoot,
      refetchType: refFor('notes'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.flashcardsRoot,
      refetchType: refFor('review'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.dueFlashcardsRoot,
      refetchType: refFor('review'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.flashcardStatsRoot,
      refetchType: refFor('review'),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.flashcardHighlightIds,
      refetchType:
        refFor('highlights') === 'active' || refFor('review') === 'active' ? 'active' : 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchFlashcardsFtsRoot,
      refetchType: refFor('review'),
    }),
  ]);
}

export function invalidateItemsBulkStatus(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemDetailRoot }),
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
  ]);
}

export function invalidateShelfMutation(
  queryClient: QueryClient,
  options?: { deletedShelf?: boolean },
): Promise<void[]> {
  const tasks = [
    queryClient.invalidateQueries({ queryKey: queryKeys.shelves }),
    queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.readingStats,
      refetchType: 'none',
    }),
  ];
  if (options?.deletedShelf) {
    tasks.push(queryClient.invalidateQueries({ queryKey: queryKeys.itemDetailRoot }));
  }
  return Promise.all(tasks);
}

export function invalidateShelfMembership(
  queryClient: QueryClient,
  itemId?: string,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.shelves }),
    queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.readingStats,
      refetchType: 'none',
    }),
    itemId
      ? queryClient.invalidateQueries({ queryKey: queryKeys.itemDetail(itemId) })
      : queryClient.invalidateQueries({ queryKey: queryKeys.itemDetailRoot }),
  ]);
}

export function invalidateTagMutation(
  queryClient: QueryClient,
  options?: { deletedTag?: boolean },
): Promise<void[]> {
  const tasks = [
    queryClient.invalidateQueries({ queryKey: queryKeys.tags }),
    queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
  ];
  if (options?.deletedTag) {
    tasks.push(queryClient.invalidateQueries({ queryKey: queryKeys.itemDetailRoot }));
  }
  return Promise.all(tasks);
}

export function invalidateTagMembership(queryClient: QueryClient, itemId: string): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.tags }),
    queryClient.invalidateQueries({ queryKey: queryKeys.libraryViewSnapshotRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemDetail(itemId) }),
  ]);
}

export function invalidateCreateHighlight(
  queryClient: QueryClient,
  itemId: string,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.highlights }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.itemHighlights(itemId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchHighlightsFtsRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.commandPaletteSearchRoot,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.readingStats,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.activityStatsRoot,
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
      queryKey: queryKeys.flashcardHighlightIds,
    }),
  ]);
}

export function invalidateUpdateHighlight(
  queryClient: QueryClient,
  itemId: string,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.highlights }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.itemHighlights(itemId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchHighlightsFtsRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.commandPaletteSearchRoot,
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
      queryKey: queryKeys.searchFlashcardsFtsRoot,
      refetchType: 'none',
    }),
  ]);
}

export function invalidateDeleteHighlight(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.highlights }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemHighlightsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchHighlightsFtsRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.commandPaletteSearchRoot,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.readingStats,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.activityStatsRoot,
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
      queryKey: queryKeys.flashcardHighlightIds,
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.flashcardStatsRoot,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchFlashcardsFtsRoot,
      refetchType: 'none',
    }),
  ]);
}

export function invalidateBookmarkMutation(
  queryClient: QueryClient,
  itemId?: string,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.bookmarks }),
    itemId
      ? queryClient.invalidateQueries({
          queryKey: queryKeys.itemBookmarks(itemId),
        })
      : queryClient.invalidateQueries({
          queryKey: queryKeys.itemBookmarksRoot,
        }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchBookmarksFtsRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.commandPaletteSearchRoot,
      refetchType: 'none',
    }),
  ]);
}

export function invalidateNoteMutation(
  queryClient: QueryClient,
  options?: { noteId?: string; includeCounts?: boolean },
): Promise<void[]> {
  const tasks: Array<Promise<void>> = [
    queryClient.invalidateQueries({ queryKey: queryKeys.notesMeta }),
    queryClient.invalidateQueries({ queryKey: queryKeys.notes }),
    queryClient.invalidateQueries({ queryKey: queryKeys.noteBacklinksRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemNotesRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemNotesCountRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchNotesFtsRoot,
      refetchType: 'active',
    }),
  ];
  if (options?.noteId) {
    tasks.push(
      queryClient.invalidateQueries({
        queryKey: queryKeys.noteDetail(options.noteId),
      }),
    );
  }
  if (options?.includeCounts) {
    tasks.push(
      queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.activityStatsRoot,
        refetchType: 'none',
      }),
    );
  }
  return Promise.all(tasks);
}

export function invalidateFlashcardMutation(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.flashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dueFlashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.flashcardStatsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.flashcardHighlightIds,
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchFlashcardsFtsRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
  ]);
}

export function invalidateFlashcardReview(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: queryKeys.flashcardsRoot,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dueFlashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.flashcardStatsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchFlashcardsFtsRoot,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
  ]);
}

export function invalidateStudySessionMutation(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: queryKeys.studyStatsRoot,
  });
}

export function invalidateSampleLibraryMutation(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.all }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.storageUsage,
      refetchType: 'none',
    }),
  ]);
}

export function invalidateBookIndexed(queryClient: QueryClient, itemId: string): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: queryKeys.bookIndexSummary,
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.itemIndexStatus(itemId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.bookContentSearchRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.commandPaletteSearchRoot,
      refetchType: 'none',
    }),
  ]);
}
