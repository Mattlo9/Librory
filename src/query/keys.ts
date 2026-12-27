import type {
  ActivityRange,
  StudyEvolutionGranularity,
  StudyStatsRange,
} from '@/types/domain';

export const FTS_GC_TIME = 30_000;

export const queryKeys = {
  all: ['library'] as const,
  libraryBootstrap: ['app', 'library-bootstrap'] as const,
  storageDirs: ['app', 'storage-dirs'] as const,
  storageUsage: ['app', 'storage-usage'] as const,

  libraryViewSnapshotRoot: ['library', 'view-snapshot'] as const,
  libraryViewSnapshot: (
    sectionKey: string,
    typeFilter: string,
    statusFilter: string,
    sortBy: string,
    shelfIds?: readonly string[],
  ) =>
    [
      'library',
      'view-snapshot',
      sectionKey,
      typeFilter,
      statusFilter,
      sortBy,
      shelfIds ?? [],
    ] as const,

  commandPaletteSearchRoot: ['library', 'command-palette-search'] as const,
  commandPaletteSearch: (
    query: string,
    itemsLimit: number,
    highlightsLimit: number,
    bookmarksLimit: number,
    contentLimit: number,
  ) =>
    [
      'library',
      'command-palette-search',
      query,
      itemsLimit,
      highlightsLimit,
      bookmarksLimit,
      contentLimit,
    ] as const,

  navCountsRoot: ['library', 'nav-counts'] as const,
  navCounts: (localDate: string) => ['library', 'nav-counts', localDate] as const,

  typeCountsRoot: ['library', 'type-counts'] as const,
  typeCounts: (
    sectionKey: string,
    statusFilter: string,
    shelfIds?: readonly string[],
  ) =>
    [
      'library',
      'type-counts',
      sectionKey,
      statusFilter,
      shelfIds ?? [],
    ] as const,

  statusCountsRoot: ['library', 'status-counts'] as const,
  statusCounts: (
    sectionKey: string,
    typeFilter: string,
    shelfIds?: readonly string[],
  ) =>
    [
      'library',
      'status-counts',
      sectionKey,
      typeFilter,
      shelfIds ?? [],
    ] as const,

  itemsRoot: ['library', 'items'] as const,
  items: (
    sectionKey: string,
    typeFilter: string,
    statusFilter: string,
    sortBy: string,
    shelfIds?: readonly string[],
  ) =>
    [
      'library',
      'items',
      sectionKey,
      typeFilter,
      statusFilter,
      sortBy,
      shelfIds ?? [],
    ] as const,

  itemDetailRoot: ['library', 'item'] as const,
  itemDetail: (id: string) => ['library', 'item', id] as const,

  searchFtsRoot: ['library', 'search-fts'] as const,
  searchFts: (query: string) => ['library', 'search-fts', query] as const,

  shelves: ['library', 'shelves'] as const,
  tags: ['library', 'tags'] as const,

  highlights: ['library', 'highlights'] as const,
  itemHighlightsRoot: ['library', 'item-highlights'] as const,
  itemHighlights: (itemId: string) =>
    ['library', 'item-highlights', itemId] as const,
  searchHighlightsFtsRoot: ['library', 'search-highlights-fts'] as const,
  searchHighlightsFts: (
    query: string,
    color?: string | null,
    itemId?: string | null,
    limit?: number,
  ) =>
    [
      'library',
      'search-highlights-fts',
      query,
      color && color !== 'all' ? color : 'all',
      itemId && itemId !== 'all' ? itemId : 'all',
      limit ?? 50,
    ] as const,

  bookmarks: ['library', 'bookmarks'] as const,
  itemBookmarksRoot: ['library', 'item-bookmarks'] as const,
  itemBookmarks: (itemId: string) =>
    ['library', 'item-bookmarks', itemId] as const,
  searchBookmarksFtsRoot: ['library', 'search-bookmarks-fts'] as const,
  searchBookmarksFts: (
    query: string,
    itemId?: string | null,
    limit?: number,
  ) =>
    [
      'library',
      'search-bookmarks-fts',
      query,
      itemId && itemId !== 'all' ? itemId : 'all',
      limit ?? 50,
    ] as const,

  notesMeta: ['library', 'notes-meta'] as const,
  notes: ['library', 'notes'] as const,
  noteDetailRoot: ['library', 'note-detail'] as const,
  noteDetail: (id: string) => ['library', 'note-detail', id] as const,
  noteBacklinksRoot: ['library', 'note-backlinks'] as const,
  noteBacklinks: (id: string, title: string) =>
    ['library', 'note-backlinks', id, title] as const,
  itemNotesRoot: ['library', 'item-notes'] as const,
  itemNotes: (itemId: string) => ['library', 'item-notes', itemId] as const,
  itemNotesCountRoot: ['library', 'item-notes-count'] as const,
  itemNotesCount: (itemId: string) =>
    ['library', 'item-notes-count', itemId] as const,
  searchNotesFtsRoot: ['library', 'search-notes-fts'] as const,
  searchNotesFts: (
    query: string,
    folder?: string | null,
    itemId?: string | null,
    unlinkedOnly?: boolean,
    limit?: number,
  ) =>
    [
      'library',
      'search-notes-fts',
      query,
      folder && folder !== 'all' ? folder : 'all',
      unlinkedOnly ? '__none__' : itemId && itemId !== 'all' ? itemId : 'all',
      limit ?? 50,
    ] as const,

  flashcardsRoot: ['library', 'flashcards'] as const,
  flashcards: ['library', 'flashcards', 'list'] as const,
  dueFlashcardsRoot: ['library', 'due-flashcards'] as const,
  dueFlashcards: (localDate: string, itemId: string | null) =>
    ['library', 'due-flashcards', localDate, itemId ?? 'all'] as const,
  flashcardHighlightIds: ['library', 'flashcard-highlight-ids'] as const,
  flashcardStatsRoot: ['library', 'flashcard-stats'] as const,
  flashcardStats: (localDate: string) =>
    ['library', 'flashcard-stats', localDate] as const,
  searchFlashcardsFtsRoot: ['library', 'search-flashcards-fts'] as const,
  searchFlashcardsFts: (
    query: string,
    itemId?: string | null,
    cardType?: string | null,
    status?: string | null,
    localDate?: string | null,
    limit?: number,
  ) =>
    [
      'library',
      'search-flashcards-fts',
      query,
      itemId && itemId !== 'all' ? itemId : 'all',
      cardType && cardType !== 'all' ? cardType : 'all',
      status && status !== 'all' ? status : 'all',
      status === 'due' ? (localDate ?? '') : '',
      limit ?? 50,
    ] as const,

  readingStats: ['library', 'stats'] as const,
  activityStatsRoot: ['library', 'activity-stats'] as const,
  activityStats: (range: ActivityRange, localDate: string) =>
    ['library', 'activity-stats', range, localDate] as const,

  studyStatsRoot: ['library', 'study-stats'] as const,
  studyOverview: (range: StudyStatsRange, localDate: string) =>
    ['library', 'study-stats', 'overview', range, localDate] as const,
  studyEvolution: (
    granularity: StudyEvolutionGranularity,
    localDate: string,
  ) => ['library', 'study-stats', 'evolution', granularity, localDate] as const,

  pomodoroBookOptions: ['library', 'pomodoro-books'] as const,
  searchBookOptions: ['library', 'search-book-options'] as const,
  hasSample: ['library', 'has-sample'] as const,

  bookContentSearchRoot: ['library', 'book-content-search'] as const,
  bookContentSearch: (filterKey: string) =>
    ['library', 'book-content-search', filterKey] as const,
  bookIndexSummary: ['library', 'book-index-summary'] as const,
  itemIndexStatusRoot: ['library', 'item-index-status'] as const,
  itemIndexStatus: (itemId: string) =>
    ['library', 'item-index-status', itemId] as const,
};
