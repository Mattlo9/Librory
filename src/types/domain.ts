export const ITEM_TYPES = [
  'book',
  'summary',
  'article',
  'paper',
  'course',
  'unsorted',
] as const;

export type ItemType = (typeof ITEM_TYPES)[number];

export const ITEM_STATUSES = [
  'inbox',
  'to_read',
  'reading',
  'reference',
  'finished',
] as const;

export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const FILE_FORMATS = ['pdf', 'epub'] as const;
export type FileFormat = (typeof FILE_FORMATS)[number];

export const SHELF_CATEGORIES = [
  'project',
  'area',
  'author',
  'custom',
] as const;
export type ShelfCategory = (typeof SHELF_CATEGORIES)[number];

export const HIGHLIGHT_COLORS = ['amber', 'sage', 'clay', 'slate'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

export const POMODORO_PHASES = ['focus', 'short_break', 'long_break'] as const;
export type PomodoroPhase = (typeof POMODORO_PHASES)[number];

export type StudyStatsRange = 'all' | '30d' | '7d';

export type StudyEvolutionGranularity =
  | 'day14'
  | 'day30'
  | 'week12'
  | 'month12'
  | 'year';

export interface StudyEvolutionBucket {
  key: string;
  label: string;
  fullLabel: string;
  focusSeconds: number;
  cumulativeSeconds: number;
  sessions: number;
  isCurrentPeriod: boolean;
}

export interface StudyEvolutionBookBreakdown {
  itemId: string | null;
  title: string;
  author: string;
  focusSeconds: number;
  sessions: number;
  sharePercent: number;
}

export interface StudyPeriodSummary {
  currentSeconds: number;
  previousSeconds: number;
  currentSessions: number;
  deltaPercent: number | null;
}

export interface StudyEvolutionStats {
  granularity: StudyEvolutionGranularity;
  buckets: StudyEvolutionBucket[];
  periodTotalSeconds: number;
  periodSessions: number;
  averageBucketSeconds: number;
  averageActiveBucketSeconds: number;
  bestBucket: StudyEvolutionBucket | null;
  summaries: {
    today: StudyPeriodSummary;
    thisWeek: StudyPeriodSummary;
    thisMonth: StudyPeriodSummary;
    allTimeSeconds: number;
    allTimeSessions: number;
  };
  bookBreakdown: StudyEvolutionBookBreakdown[];
}

export type NavigationSection =
  | 'inbox'
  | 'all'
  | 'favorites'
  | 'recent'
  | 'highlights'
  | 'review'
  | 'search'
  | 'notes'
  | 'stats'
  | 'settings'
  | { kind: 'shelf'; shelfId: string }
  | { kind: 'tag'; tagId: string };

export type ViewMode = 'grid' | 'list';

export type SortOption =
  | 'created_desc'
  | 'title_asc'
  | 'author_asc'
  | 'rating_desc'
  | 'year_desc';

export const CITATION_FORMATS = ['apa', 'mla', 'bibtex'] as const;
export type CitationFormat = (typeof CITATION_FORMATS)[number];

export type ThemePreference = 'light' | 'dark' | 'system';

export type ResolvedTheme = 'light' | 'dark';

export interface LibraryItem {
  id: string;
  title: string;
  author: string;
  type: ItemType;
  status: ItemStatus;
  file_path: string;
  cover_path: string | null;
  cover_preset: string | null;
  file_format: FileFormat;
  file_hash: string | null;
  file_size: number;
  page_count: number;
  current_page: number;
  is_favorite: number;
  notes: string;
  source_url: string | null;
  rating: number | null;
  publication_year: number | null;
  started_at: string | null;
  finished_at: string | null;
  last_opened_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateItemInput {
  id?: string;
  title: string;
  author?: string;
  type?: ItemType;
  status?: ItemStatus;
  file_path: string;
  cover_path?: string | null;
  cover_preset?: string | null;
  file_format: FileFormat;
  file_hash?: string | null;
  file_size?: number;
  page_count?: number;
  current_page?: number;
  is_favorite?: number;
  notes?: string;
  source_url?: string | null;
  rating?: number | null;
  publication_year?: number | null;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface UpdateItemInput {
  title?: string;
  author?: string;
  type?: ItemType;
  status?: ItemStatus;
  cover_path?: string | null;
  cover_preset?: string | null;
  page_count?: number;
  current_page?: number;
  is_favorite?: number;
  notes?: string;
  source_url?: string | null;
  rating?: number | null;
  publication_year?: number | null;
  started_at?: string | null;
  finished_at?: string | null;
  last_opened_at?: string | null;
}

export interface LibraryItemWithRelations extends LibraryItem {
  shelf_ids: string[];
  tag_ids: string[];
}

export interface ItemFilter {
  status?: ItemStatus;
  type?: ItemType;
  shelfId?: string;
  shelfIds?: string[];
  tagId?: string;
  favoriteOnly?: boolean;
  recentOnly?: boolean;
  sortBy?: SortOption;
  limit?: number;
}

export interface Shelf {
  id: string;
  name: string;
  parent_id: string | null;
  category: ShelfCategory;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ShelfWithCount extends Shelf {
  direct_item_count: number;
  item_count: number;
}

export interface ShelfTreeNode extends ShelfWithCount {
  children: ShelfTreeNode[];
}

export interface CreateShelfInput {
  name: string;
  parent_id?: string | null;
  category?: ShelfCategory;
  sort_order?: number;
}

export interface UpdateShelfInput {
  name?: string;
  parent_id?: string | null;
  category?: ShelfCategory;
  sort_order?: number;
}

export interface Tag {
  id: string;
  name: string;
  color: string | null;
  created_at: string;
}

export interface TagWithCount extends Tag {
  item_count: number;
}

export interface CreateTagInput {
  name: string;
  color?: string | null;
}

export interface UpdateTagInput {
  name?: string;
  color?: string | null;
}

export interface Highlight {
  id: string;
  item_id: string;
  quote_text: string;
  note_markdown: string;
  page_number: number | null;
  location_cfi: string | null;
  color: HighlightColor;
  created_at: string;
  updated_at: string;
}

export interface HighlightWithItem extends Highlight {
  item_title: string;
  item_author: string;
  item_type: ItemType;
  item_file_format: FileFormat;
  item_file_path: string;
}

export interface CreateHighlightInput {
  item_id: string;
  quote_text: string;
  note_markdown?: string;
  page_number?: number | null;
  location_cfi?: string | null;
  color?: HighlightColor;
}

export interface UpdateHighlightInput {
  quote_text?: string;
  note_markdown?: string;
  page_number?: number | null;
  location_cfi?: string | null;
  color?: HighlightColor;
}

export interface Bookmark {
  id: string;
  item_id: string;
  page_number: number;
  location_cfi: string | null;
  title: string;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface BookmarkWithItem extends Bookmark {
  item_title: string;
  item_author: string;
  item_type: ItemType;
  item_file_format: FileFormat;
  item_file_path: string;
}

export interface CreateBookmarkInput {
  item_id: string;
  page_number: number;
  location_cfi?: string | null;
  title?: string;
  note?: string;
}

export interface UpdateBookmarkInput {
  title?: string;
  note?: string;
  page_number?: number;
  location_cfi?: string | null;
}

export interface SaveReadingProgressInput {
  itemId: string;
  currentPage: number;
  pageCount?: number;
  markFinished?: boolean;
}

export interface FtsSearchResult {
  item: LibraryItem;
  rank: number;
}

export interface StorageDiagnostics {
  appDataPath: string;
  booksPath: string;
  coversPath: string;
  dbExpectedPath: string;
  booksReady: boolean;
  coversReady: boolean;
}

export interface DatabaseHealthReport {
  connected: boolean;
  journalMode: string;
  foreignKeysEnabled: boolean;
  recursiveTriggersEnabled: boolean;
  tables: string[];
  missingTables: string[];
  appliedMigrations: number[];
  itemsCount: number;
  ftsIndexedCount: number;
}

export type ImportFileOutcome = 'imported' | 'duplicate' | 'unsupported' | 'error';

export interface ImportBatchProgress {
  active: boolean;
  current: number;
  total: number;
  currentFilename: string;
}

export interface ImportBatchSummary {
  imported: LibraryItem[];
  duplicates: string[];
  unsupported: string[];
  errors: Array<{ filename: string; reason: string }>;
}

export interface ExtractedDocumentMeta {
  title: string | null;
  author: string | null;
  publicationYear?: number | null;
  pageCount: number;
  coverWebpBytes: Uint8Array | null;
}

export interface ReadingStatsSnapshot {
  totals: {
    totalItems: number;
    finishedCount: number;
    readingCount: number;
    toReadCount: number;
    inboxCount: number;
    referenceCount: number;
    totalPagesRead: number;
    totalLibraryPages: number;
    completionRate: number;
    averageActiveProgress: number;
    totalHighlights: number;
    pdfCount: number;
    epubCount: number;
  };
  byStatus: Array<{ status: ItemStatus; count: number }>;
  byType: Array<{ type: ItemType; count: number }>;
  inProgressItems: LibraryItem[];
  recentlyFinished: LibraryItem[];
  topShelves: Array<{
    id: string;
    name: string;
    totalCount: number;
    finishedCount: number;
  }>;
}

export interface StudySession {
  id: string;
  item_id: string | null;
  phase: PomodoroPhase;
  planned_seconds: number;
  duration_seconds: number;
  completed: number;
  started_at: string;
  ended_at: string;
  local_date: string;
  local_hour: number;
  created_at: string;
}

export interface CreateStudySessionInput {
  item_id?: string | null;
  phase: PomodoroPhase;
  planned_seconds: number;
  duration_seconds: number;
  completed: boolean;
  started_at: string;
  ended_at: string;
  local_date: string;
  local_hour: number;
}

export interface StudyHeatmapDay {
  date: string;
  sessions: number;
  focusSeconds: number;
  intensity: 0 | 1 | 2 | 3 | 4;
}

export interface StudyOverviewStats {
  range: StudyStatsRange;
  totalSessions: number;
  completedSessions: number;
  totalFocusSeconds: number;
  activeDays: number;
  peakHour: number | null;
  currentStreakDays: number;
  longestStreakDays: number;
  topBook: {
    itemId: string;
    title: string;
    author: string;
    focusSeconds: number;
    sessions: number;
  } | null;
  heatmapDays: StudyHeatmapDay[];
  todayFocusSeconds: number;
  todaySessions: number;
  rangeStartDate: string | null;
}

export interface PomodoroBookOption {
  id: string;
  title: string;
  author: string;
  status: ItemStatus;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  folder: string;
  item_id: string | null;
  is_pinned: number;
  created_at: string;
  updated_at: string;
}

export interface NoteWithItem extends Note {
  tags: string[];
  item_title: string | null;
  item_author: string | null;
}

export interface NoteMetaWithItem {
  id: string;
  title: string;
  snippet: string;
  folder: string;
  item_id: string | null;
  is_pinned: 0 | 1;
  created_at: string;
  updated_at: string;
  tags: string[];
  item_title: string | null;
  item_author: string | null;
}

export interface NoteBacklink {
  id: string;
  title: string;
}

export interface CreateNoteInput {
  title: string;
  content?: string;
  folder?: string;
  tags?: string[];
  item_id?: string | null;
  is_pinned?: boolean;
}

export interface UpdateNoteInput {
  title?: string;
  content?: string;
  folder?: string;
  tags?: string[];
  item_id?: string | null;
  is_pinned?: boolean;
}

export type ActivityRange = '6m' | '30d' | '7d';

export interface ActivityBucket {
  key: string;
  label: string;
  fullLabel: string;
  addedCount: number;
  finishedCount: number;
  highlightsCount: number;
  notesCount: number;
}

export interface ActivityStatsSnapshot {
  range: ActivityRange;
  buckets: ActivityBucket[];
  totals: {
    added: number;
    finished: number;
    highlights: number;
    notes: number;
    total: number;
  };
}

export const FLASHCARD_TYPES = ['qa', 'cloze', 'recall'] as const;
export type FlashcardType = (typeof FLASHCARD_TYPES)[number];

export const FLASHCARD_STATES = [
  'new',
  'learning',
  'review',
  'relearning',
] as const;
export type FlashcardState = (typeof FLASHCARD_STATES)[number];

export type ReviewRating = 1 | 2 | 3 | 4;

export interface Flashcard {
  id: string;
  highlight_id: string | null;
  item_id: string | null;
  card_type: FlashcardType;
  front_markdown: string;
  back_markdown: string;
  source_quote: string;
  page_number: number | null;
  highlight_color: HighlightColor | null;
  state: FlashcardState;
  due_date: string;
  interval_days: number;
  ease_factor: number;
  repetitions: number;
  lapses: number;
  is_suspended: number;
  last_reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FlashcardWithItem extends Flashcard {
  item_title: string | null;
  item_author: string | null;
  item_file_format: FileFormat | null;
  item_file_path: string | null;
  rating_preview_days: [number, number, number, number];
}

export interface CreateFlashcardInput {
  highlight_id?: string | null;
  item_id?: string | null;
  card_type?: FlashcardType;
  front_markdown: string;
  back_markdown?: string;
  source_quote?: string;
  page_number?: number | null;
  highlight_color?: HighlightColor | null;
  due_date?: string;
}

export interface BulkCreateFlashcardsInput {
  highlight_ids: string[];
  card_type?: FlashcardType;
  due_date: string;
  skip_existing?: boolean;
}

export interface UpdateFlashcardInput {
  card_type?: FlashcardType;
  front_markdown?: string;
  back_markdown?: string;
  source_quote?: string;
  page_number?: number | null;
  highlight_color?: HighlightColor | null;
  is_suspended?: boolean;
}

export interface ReviewFlashcardInput {
  id: string;
  rating: ReviewRating;
  local_date: string;
  review_duration_ms?: number;
}

export interface ReviewFlashcardResult {
  card: FlashcardWithItem;
  reviewId: string;
  nextIntervalDays: number;
  nextDueDate: string;
}

export interface FlashcardStatsSummary {
  totalCards: number;
  dueToday: number;
  newCards: number;
  learningCards: number;
  matureCards: number;
  suspendedCards: number;
  reviewedToday: number;
  retentionRate30d: number;
  reviewStreakDays: number;
  dueTomorrow: number;
}

export type BookIndexState = 'pending' | 'indexed' | 'empty' | 'error';

export interface BookIndexStatus {
  item_id: string;
  status: BookIndexState;
  section_count: number;
  word_count: number;
  error_message: string;
  indexed_at: string;
}

export interface BookIndexSummary {
  totalLocalBooks: number;
  indexedBooks: number;
  emptyBooks: number;
  errorBooks: number;
  pendingBooks: number;
  indexedSampleBooks: number;
  totalSections: number;
  totalWords: number;
}

export interface UnindexedBookCandidate {
  id: string;
  title: string;
  file_path: string;
  file_format: FileFormat;
  file_size: number;
}

export interface BookContentSectionInput {
  page_number: number;
  section_title?: string;
  content: string;
}

export interface ReplaceBookContentInput {
  item_id: string;
  sections: BookContentSectionInput[];
  status?: BookIndexState;
  error_message?: string;
}

export interface BookContentSearchHit {
  section_id: number;
  item_id: string;
  item_title: string;
  item_author: string;
  item_type: ItemType;
  item_file_format: FileFormat;
  item_file_path: string;
  item_cover_path: string | null;
  item_cover_preset: string | null;
  page_number: number;
  section_title: string;
  snippet: string;
  rank: number;
}

export interface BookContentSearchResponse {
  hits: BookContentSearchHit[];
  totalHits: number;
  matchedBooks: number;
}

export interface BookContentSearchFilter {
  query: string;
  itemId?: string | null;
  fileFormat?: FileFormat | 'all';
  itemType?: ItemType | 'all';
  limit?: number;
  offset?: number;
}

export interface NavigationCounts {
  inbox: number;
  all: number;
  favorites: number;
  recent: number;
  highlights: number;
  notes: number;
  due_flashcards: number;
}

export interface GcReport {
  scannedFiles: number;
  removedFiles: number;
  freedBytes: number;
  failedFiles: number;
}

export interface RustImportReport {
  status: 'imported' | 'duplicate';
  itemId: string;
  filePath: string;
  fileFormat: FileFormat;
  fileSize: number;
  fileHash: string;
  originalFilename: string;
}

export interface VaultExportResult {
  exportedCount: number;
  rootDir: string;
}

export interface AnkiExportReport {
  path: string;
  exportedCount: number;
}

export interface BackupReport {
  path: string;
  sizeBytes: number;
  createdAt: string;
}

export interface BackupCounts {
  items: number;
  highlights: number;
  notes: number;
  flashcards: number;
  shelves: number;
  tags: number;
  studySessions: number;
  bookFiles: number;
  coverFiles: number;
}

export type BackupArchiveKind = 'full_zip' | 'sqlite_only';

export interface FullBackupReport {
  path: string;
  sizeBytes: number;
  createdAt: string;
  appVersion: string;
  schemaVersion: number;
  counts: BackupCounts;
  missingFiles: string[];
}

export interface BackupInspectReport {
  restoreToken: string;
  sourceFilename: string;
  kind: BackupArchiveKind;
  sizeBytes: number;
  createdAt: string | null;
  appVersion: string | null;
  schemaVersion: number;
  counts: BackupCounts;
  warnings: string[];
}

export interface RestoreReport {
  kind: BackupArchiveKind;
  restoredAt: string;
  counts: BackupCounts;
  safetyBackupPath: string | null;
}

export interface StorageUsageReport {
  appDataPath: string;
  appConfigPath: string;
  dbPath: string;
  booksPath: string;
  coversPath: string;
  dbBytes: number;
  booksBytes: number;
  coversBytes: number;
  safetyBackupsBytes: number;
  totalBytes: number;
  booksFileCount: number;
  coversFileCount: number;
  safetyBackupsCount: number;
  schemaVersion: number;
  journalMode: string;
  quickCheckOk: boolean;
}

export interface EpubMetadataReport {
  title: string | null;
  author: string | null;
  publicationYear: number | null;
  pageCount: number;
  hasCover: boolean;
  coverMimeType: string | null;
}

export interface EpubChapterSummary {
  index: number;
  zipPath: string;
  title: string;
  isHtml: boolean;
}

export interface EpubTocEntry {
  id: string;
  label: string;
  chapterIndex: number;
  anchorId: string | null;
  depth: number;
}

export interface EpubBookManifest {
  title: string;
  author: string | null;
  chapterCount: number;
  chapters: EpubChapterSummary[];
  toc: EpubTocEntry[];
}

export interface EpubChapterPayload {
  index: number;
  zipPath: string;
  title: string;
  isHtml: boolean;
  rawMarkup: string;
}

export interface FetchedWebPage {
  requestedUrl: string;
  finalUrl: string;
  statusCode: number;
  contentType: string;
  html: string;
  byteLength: number;
}

export interface WebArticleTocEntry {
  id: string;
  label: string;
  depth: number;
}

export interface SaveWebArticleEpubInput {
  itemId: string;
  title: string;
  author: string;
  siteName: string | null;
  sourceUrl: string | null;
  publishedAt: string | null;
  language: string | null;
  readingMinutes: number | null;
  bodyXhtml: string;
  imageUrls: string[];
  coverImageUrl: string | null;
  tocEntries: WebArticleTocEntry[];
}

export interface SavedWebArticleEpubReport {
  itemId: string;
  filePath: string;
  fileSize: number;
  fileHash: string;
  embeddedImages: number;
  failedImages: number;
  hasCover: boolean;
}

export interface ActivityBucketCount {
  key: string;
  addedCount: number;
  finishedCount: number;
  highlightsCount: number;
  notesCount: number;
}

export interface ActivityStatsSqlPayload {
  range: ActivityRange;
  buckets: ActivityBucketCount[];
  totals: ActivityStatsSnapshot['totals'];
}

export type StudyOverviewSqlPayload = Omit<StudyOverviewStats, 'rangeStartDate'>;

export interface StudyEvolutionBucketRaw {
  key: string;
  focusSeconds: number;
  cumulativeSeconds: number;
  sessions: number;
  isCurrentPeriod: boolean;
}

export interface StudyEvolutionSqlPayload {
  granularity: StudyEvolutionGranularity;
  summaries: StudyEvolutionStats['summaries'];
  buckets: StudyEvolutionBucketRaw[];
  periodTotalSeconds: number;
  periodSessions: number;
  averageBucketSeconds: number;
  averageActiveBucketSeconds: number;
  bestBucket: StudyEvolutionBucketRaw | null;
  bookBreakdown: StudyEvolutionStats['bookBreakdown'];
}

export interface LibraryBootstrapPayload {
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
  nav_counts: NavigationCounts;
  has_sample: boolean;
  items: LibraryItemWithRelations[];
  counts_by_type: Record<ItemType | 'all', number>;
  counts_by_status: Record<ItemStatus | 'all', number>;
}

export interface LibraryViewSnapshotPayload {
  items: LibraryItemWithRelations[];
  counts_by_type: Record<ItemType | 'all', number>;
  counts_by_status: Record<ItemStatus | 'all', number>;
}

export interface CommandPaletteSearchPayload {
  items: FtsSearchResult[];
  highlights: HighlightWithItem[];
  bookmarks: BookmarkWithItem[];
  book_content: BookContentSearchResponse;
}

export interface StatsDashboardPayload {
  reading: ReadingStatsSnapshot;
  activity: ActivityStatsSqlPayload;
  study_overview: StudyOverviewSqlPayload;
  study_evolution: StudyEvolutionSqlPayload;
}
