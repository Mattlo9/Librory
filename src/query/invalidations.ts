import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/query/keys';

export function invalidateBookImport(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.readingStats }),
    queryClient.invalidateQueries({ queryKey: queryKeys.activityStatsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.pomodoroBookOptions }),
    queryClient.invalidateQueries({ queryKey: queryKeys.shelves }),
    queryClient.invalidateQueries({ queryKey: queryKeys.hasSample }),
    queryClient.invalidateQueries({ queryKey: queryKeys.bookIndexSummary }),
    queryClient.invalidateQueries({ queryKey: queryKeys.searchBookOptions }),
  ]);
}

export function invalidateItemsDelete(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: queryKeys.all });
}

export function invalidateItemsBulkStatus(
  queryClient: QueryClient,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemDetailRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.readingStats }),
    queryClient.invalidateQueries({ queryKey: queryKeys.activityStatsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.pomodoroBookOptions }),
  ]);
}

export function invalidateShelfMutation(
  queryClient: QueryClient,
  options?: { deletedShelf?: boolean },
): Promise<void[]> {
  const tasks = [
    queryClient.invalidateQueries({ queryKey: queryKeys.shelves }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.readingStats }),
  ];
  if (options?.deletedShelf) {
    tasks.push(
      queryClient.invalidateQueries({ queryKey: queryKeys.itemDetailRoot }),
    );
  }
  return Promise.all(tasks);
}

export function invalidateShelfMembership(
  queryClient: QueryClient,
  itemId?: string,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.shelves }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.readingStats }),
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
    queryClient.invalidateQueries({ queryKey: queryKeys.itemsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.typeCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.statusCountsRoot }),
  ];
  if (options?.deletedTag) {
    tasks.push(
      queryClient.invalidateQueries({ queryKey: queryKeys.itemDetailRoot }),
    );
  }
  return Promise.all(tasks);
}

export function invalidateTagMembership(
  queryClient: QueryClient,
  itemId: string,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.tags }),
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
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.readingStats }),
    queryClient.invalidateQueries({ queryKey: queryKeys.activityStatsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.flashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dueFlashcardsRoot }),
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
    queryClient.invalidateQueries({ queryKey: queryKeys.flashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dueFlashcardsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchFlashcardsFtsRoot,
      refetchType: 'active',
    }),
  ]);
}

export function invalidateDeleteHighlight(
  queryClient: QueryClient,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.highlights }),
    queryClient.invalidateQueries({ queryKey: queryKeys.itemHighlightsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchHighlightsFtsRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.readingStats }),
    queryClient.invalidateQueries({ queryKey: queryKeys.activityStatsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.flashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dueFlashcardsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.flashcardHighlightIds,
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.flashcardStatsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchFlashcardsFtsRoot,
      refetchType: 'active',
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
      queryClient.invalidateQueries({ queryKey: queryKeys.activityStatsRoot }),
    );
  }
  return Promise.all(tasks);
}

export function invalidateFlashcardMutation(
  queryClient: QueryClient,
): Promise<void[]> {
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

export function invalidateFlashcardReview(
  queryClient: QueryClient,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.flashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dueFlashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.flashcardStatsRoot }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.searchFlashcardsFtsRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
  ]);
}

export function invalidateStudySessionMutation(
  queryClient: QueryClient,
): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: queryKeys.studyStatsRoot });
}

export function invalidateSampleLibraryMutation(
  queryClient: QueryClient,
): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: queryKeys.all });
}

export function invalidateBookIndexed(
  queryClient: QueryClient,
  itemId: string,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.bookIndexSummary }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.itemIndexStatus(itemId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.bookContentSearchRoot,
      refetchType: 'active',
    }),
  ]);
}
