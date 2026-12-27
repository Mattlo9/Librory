import type {
  ActivityRange,
  ActivityStatsSqlPayload,
  AnkiExportReport,
  BackupInspectReport,
  BackupReport,
  BookContentSearchResponse,
  BookIndexStatus,
  BookIndexSummary,
  Bookmark,
  BookmarkWithItem,
  BulkCreateFlashcardsInput,
  CommandPaletteSearchPayload,
  CreateBookmarkInput,
  CreateFlashcardInput,
  CreateHighlightInput,
  CreateItemInput,
  CreateNoteInput,
  CreateShelfInput,
  CreateStudySessionInput,
  CreateTagInput,
  EpubBookManifest,
  EpubChapterPayload,
  EpubMetadataReport,
  FetchedWebPage,
  FileFormat,
  FlashcardStatsSummary,
  FlashcardType,
  FlashcardWithItem,
  FtsSearchResult,
  FullBackupReport,
  GcReport,
  Highlight,
  HighlightColor,
  HighlightWithItem,
  ItemFilter,
  ItemStatus,
  ItemType,
  LibraryBootstrapPayload,
  LibraryItem,
  LibraryItemWithRelations,
  LibraryViewSnapshotPayload,
  NavigationCounts,
  NoteBacklink,
  NoteMetaWithItem,
  NoteWithItem,
  PomodoroBookOption,
  ReadingStatsSnapshot,
  ReplaceBookContentInput,
  RestoreReport,
  ReviewFlashcardInput,
  ReviewFlashcardResult,
  RustImportReport,
  SavedWebArticleEpubReport,
  SaveReadingProgressInput,
  SaveWebArticleEpubInput,
  Shelf,
  ShelfWithCount,
  StatsDashboardPayload,
  StorageDiagnostics,
  StorageUsageReport,
  StudyEvolutionGranularity,
  StudyEvolutionSqlPayload,
  StudyOverviewSqlPayload,
  StudySession,
  StudyStatsRange,
  Tag,
  TagWithCount,
  UnindexedBookCandidate,
  UpdateBookmarkInput,
  UpdateFlashcardInput,
  UpdateHighlightInput,
  UpdateItemInput,
  UpdateNoteInput,
  UpdateShelfInput,
  UpdateTagInput,
  VaultExportResult,
} from '@/types/domain';

export interface IpcCommandMap {
  // Files & OS Integration
  ensure_storage_directories: { args: void; result: StorageDiagnostics };
  remove_stored_file: { args: { relativePath: string }; result: void };
  gc_orphan_files: { args: void; result: GcReport };
  open_stored_book: { args: { relativePath: string }; result: void };
  reveal_stored_book: { args: { relativePath: string }; result: void };
  open_external_url: { args: { url: string }; result: void };
  pick_importable_files: { args: void; result: string[] };
  import_book_file: {
    args: { sourcePath: string; itemId: string; batchHashes?: string[] };
    result: RustImportReport;
  };
  export_markdown_file: {
    args: { suggestedFilename: string; content: string };
    result: string | null;
  };
  export_obsidian_vault_from_db: {
    args: void;
    result: VaultExportResult | null;
  };
  export_anki_tsv_from_db: {
    args: { itemId?: string | null; suggestedFilename?: string | null };
    result: AnkiExportReport | null;
  };
  backup_database: {
    args: void;
    result: BackupReport | null;
  };
  backup_full_library: {
    args: void;
    result: FullBackupReport | null;
  };
  pick_and_inspect_backup: {
    args: void;
    result: BackupInspectReport | null;
  };
  restore_backup: {
    args: { restoreToken: string };
    result: RestoreReport;
  };
  get_storage_usage: {
    args: void;
    result: StorageUsageReport;
  };
  open_data_directory: {
    args: void;
    result: void;
  };
  epub_extract_metadata: {
    args: { relativePath: string };
    result: EpubMetadataReport;
  };
  epub_open_book: {
    args: { relativePath: string };
    result: EpubBookManifest;
  };
  epub_get_chapter: {
    args: { relativePath: string; chapterIndex: number };
    result: EpubChapterPayload;
  };
  web_fetch_article_html: {
    args: { url: string };
    result: FetchedWebPage;
  };
  save_web_article_epub: {
    args: { input: SaveWebArticleEpubInput };
    result: SavedWebArticleEpubReport;
  };

  // Library Items
  db_bootstrap_library: {
    args: { filter?: ItemFilter; localDate?: string; includeNotes?: boolean };
    result: LibraryBootstrapPayload;
  };
  db_get_library_view_snapshot: {
    args: { filter?: ItemFilter; includeNotes?: boolean };
    result: LibraryViewSnapshotPayload;
  };
  db_command_palette_search: {
    args: {
      query: string;
      itemsLimit?: number;
      highlightsLimit?: number;
      bookmarksLimit?: number;
      contentLimit?: number;
    };
    result: CommandPaletteSearchPayload;
  };
  db_list_items: { args: { filter?: ItemFilter }; result: LibraryItem[] };
  db_list_items_with_relations: {
    args: { filter?: ItemFilter };
    result: LibraryItemWithRelations[];
  };
  db_get_item_with_relations_by_id: {
    args: { id: string };
    result: LibraryItemWithRelations | null;
  };
  db_find_items_by_source_url: {
    args: { sourceUrl: string };
    result: LibraryItem[];
  };
  db_create_item: { args: { input: CreateItemInput }; result: LibraryItem };
  db_update_item: {
    args: { id: string; patch: UpdateItemInput };
    result: LibraryItem | null;
  };
  db_bulk_update_items_status: {
    args: { ids: string[]; status: ItemStatus };
    result: void;
  };
  db_bulk_delete_items: {
    args: { ids: string[] };
    result: Array<{ id: string; file_path: string; cover_path: string | null }>;
  };
  db_save_reading_progress: {
    args: { input: SaveReadingProgressInput };
    result: LibraryItem | null;
  };
  db_search_items_fts: {
    args: { query: string; limit?: number };
    result: FtsSearchResult[];
  };
  db_get_item_counts_by_type: {
    args: { filter?: Omit<ItemFilter, 'type' | 'sortBy' | 'limit'> };
    result: Record<ItemType | 'all', number>;
  };
  db_get_item_counts_by_status: {
    args: { filter?: Omit<ItemFilter, 'status' | 'sortBy' | 'limit'> };
    result: Record<ItemStatus | 'all', number>;
  };
  db_get_navigation_counts: {
    args: { localDate?: string };
    result: NavigationCounts;
  };
  db_has_sample_items: { args: void; result: boolean };

  // Shelves & Tags
  db_list_shelves_with_counts: { args: void; result: ShelfWithCount[] };
  db_create_shelf: { args: { input: CreateShelfInput }; result: Shelf };
  db_update_shelf: {
    args: { id: string; patch: UpdateShelfInput };
    result: Shelf | null;
  };
  db_delete_shelf: { args: { id: string }; result: void };
  db_assign_item_to_shelf: {
    args: { itemId: string; shelfId: string };
    result: void;
  };
  db_remove_item_from_shelf: {
    args: { itemId: string; shelfId: string };
    result: void;
  };
  db_bulk_assign_items_to_shelf: {
    args: { itemIds: string[]; shelfId: string };
    result: void;
  };
  db_bulk_remove_items_from_shelf: {
    args: { itemIds: string[]; shelfId: string };
    result: void;
  };
  db_list_tags_with_counts: { args: void; result: TagWithCount[] };
  db_create_tag: { args: { input: CreateTagInput }; result: Tag };
  db_update_tag: {
    args: { id: string; patch: UpdateTagInput };
    result: Tag | null;
  };
  db_delete_tag: { args: { id: string }; result: void };
  db_assign_tag_to_item: {
    args: { itemId: string; tagId: string };
    result: void;
  };
  db_remove_tag_from_item: {
    args: { itemId: string; tagId: string };
    result: void;
  };

  // Highlights
  db_list_highlights_with_items: { args: void; result: HighlightWithItem[] };
  db_list_highlights_by_item: {
    args: { itemId: string };
    result: Highlight[];
  };
  db_create_highlight: {
    args: { input: CreateHighlightInput };
    result: Highlight;
  };
  db_update_highlight: {
    args: { id: string; patch: UpdateHighlightInput };
    result: Highlight | null;
  };
  db_search_highlights_fts: {
    args: {
      query: string;
      color?: HighlightColor | null;
      itemId?: string | null;
      limit?: number;
    };
    result: HighlightWithItem[];
  };
  db_delete_highlight: { args: { id: string }; result: void };

  // Bookmarks
  db_list_bookmarks_by_item: {
    args: { itemId: string };
    result: Bookmark[];
  };
  db_list_bookmarks_with_items: { args: void; result: BookmarkWithItem[] };
  db_create_bookmark: {
    args: { input: CreateBookmarkInput };
    result: Bookmark;
  };
  db_update_bookmark: {
    args: { id: string; patch: UpdateBookmarkInput };
    result: Bookmark | null;
  };
  db_delete_bookmark: { args: { id: string }; result: void };
  db_search_bookmarks_fts: {
    args: {
      query: string;
      itemId?: string | null;
      limit?: number;
    };
    result: BookmarkWithItem[];
  };

  // Seed
  db_seed_sample_library: {
    args: { localDate?: string | null };
    result: void;
  };
  db_clear_sample_library: { args: void; result: string[] };

  // Notes
  db_list_notes_meta: { args: void; result: NoteMetaWithItem[] };
  db_list_notes_with_items: { args: void; result: NoteWithItem[] };
  db_count_notes_by_item: { args: { itemId: string }; result: number };
  db_list_notes_by_item: {
    args: { itemId: string };
    result: NoteWithItem[];
  };
  db_get_note_by_id: { args: { id: string }; result: NoteWithItem | null };
  db_list_note_backlinks: {
    args: { excludeId: string; title: string };
    result: NoteBacklink[];
  };
  db_search_notes_fts: {
    args: {
      query: string;
      folder?: string | null;
      itemId?: string | null;
      unlinkedOnly?: boolean;
      limit?: number;
    };
    result: NoteMetaWithItem[];
  };
  db_create_note: { args: { input: CreateNoteInput }; result: NoteWithItem };
  db_update_note: {
    args: { id: string; patch: UpdateNoteInput };
    result: NoteWithItem | null;
  };
  db_delete_note: { args: { id: string }; result: void };

  // Flashcards
  db_list_flashcards_with_items: { args: void; result: FlashcardWithItem[] };
  db_list_due_flashcards: {
    args: { localDate: string; itemId?: string | null; limit?: number };
    result: FlashcardWithItem[];
  };
  db_list_flashcard_highlight_ids: { args: void; result: string[] };
  db_search_flashcards_fts: {
    args: {
      query: string;
      itemId?: string | null;
      cardType?: FlashcardType | null;
      status?: string | null;
      localDate?: string | null;
      limit?: number;
    };
    result: FlashcardWithItem[];
  };
  db_create_flashcard: {
    args: { input: CreateFlashcardInput };
    result: FlashcardWithItem;
  };
  db_bulk_create_flashcards_from_highlights: {
    args: { input: BulkCreateFlashcardsInput };
    result: FlashcardWithItem[];
  };
  db_update_flashcard: {
    args: { id: string; patch: UpdateFlashcardInput };
    result: FlashcardWithItem | null;
  };
  db_reset_flashcard_progress: {
    args: { id: string; localDate: string };
    result: FlashcardWithItem | null;
  };
  db_delete_flashcard: { args: { id: string }; result: void };
  db_review_flashcard: {
    args: { input: ReviewFlashcardInput };
    result: ReviewFlashcardResult;
  };
  db_get_flashcard_stats: {
    args: { localDate: string };
    result: FlashcardStatsSummary;
  };

  // Study Sessions & SQL Stats
  db_create_study_session: {
    args: { input: CreateStudySessionInput };
    result: StudySession;
  };
  db_list_pomodoro_book_options: {
    args: void;
    result: PomodoroBookOption[];
  };
  db_get_reading_stats: { args: void; result: ReadingStatsSnapshot };
  db_get_activity_stats: {
    args: { range: ActivityRange; localDate: string };
    result: ActivityStatsSqlPayload;
  };
  db_get_study_overview_stats: {
    args: { range: StudyStatsRange; localDate: string };
    result: StudyOverviewSqlPayload;
  };
  db_get_study_evolution_stats: {
    args: { granularity: StudyEvolutionGranularity; localDate: string };
    result: StudyEvolutionSqlPayload;
  };
  db_get_stats_dashboard: {
    args: {
      activityRange: ActivityRange;
      studyRange: StudyStatsRange;
      granularity: StudyEvolutionGranularity;
      localDate: string;
    };
    result: StatsDashboardPayload;
  };

  // Book Content Search & Indexing
  db_replace_book_content_index: {
    args: { input: ReplaceBookContentInput };
    result: BookIndexStatus;
  };
  db_index_epub_book: {
    args: { itemId: string; relativePath: string };
    result: BookIndexStatus;
  };
  db_search_book_content_fts: {
    args: {
      query: string;
      itemId?: string | null;
      fileFormat?: FileFormat | null;
      itemType?: ItemType | null;
      limit?: number;
      offset?: number;
    };
    result: BookContentSearchResponse;
  };
  db_get_book_index_summary: { args: void; result: BookIndexSummary };
  db_get_item_index_status: {
    args: { itemId: string };
    result: BookIndexStatus | null;
  };
  db_list_unindexed_local_books: {
    args: { includeErrors?: boolean; includeAll?: boolean; limit?: number };
    result: UnindexedBookCandidate[];
  };
}
