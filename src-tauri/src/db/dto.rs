use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;

pub fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct LibraryItem {
    pub id: String,
    pub title: String,
    pub author: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub status: String,
    pub file_path: String,
    pub cover_path: Option<String>,
    pub cover_preset: Option<String>,
    pub file_format: String,
    pub file_hash: Option<String>,
    pub file_size: i64,
    pub page_count: i64,
    pub current_page: i64,
    pub is_favorite: i64,
    pub notes: String,
    pub finished_at: Option<String>,
    pub last_opened_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub source_url: Option<String>,
    pub rating: Option<i64>,
    pub publication_year: Option<i64>,
    pub started_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct LibraryItemWithRelations {
    #[serde(flatten)]
    pub item: LibraryItem,
    pub shelf_ids: Vec<String>,
    pub tag_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ItemFilter {
    pub status: Option<String>,
    #[serde(rename = "type")]
    pub item_type: Option<String>,
    pub shelf_id: Option<String>,
    pub shelf_ids: Option<Vec<String>>,
    pub tag_id: Option<String>,
    pub favorite_only: Option<bool>,
    pub recent_only: Option<bool>,
    pub sort_by: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CreateItemInput {
    pub id: Option<String>,
    pub title: String,
    pub author: Option<String>,
    #[serde(rename = "type")]
    pub item_type: Option<String>,
    pub status: Option<String>,
    pub file_path: String,
    pub cover_path: Option<String>,
    #[serde(default)]
    pub cover_preset: Option<String>,
    pub file_format: String,
    pub file_hash: Option<String>,
    pub file_size: Option<i64>,
    pub page_count: Option<i64>,
    pub current_page: Option<i64>,
    pub is_favorite: Option<i64>,
    pub notes: Option<String>,
    #[serde(default)]
    pub source_url: Option<String>,
    #[serde(default)]
    pub rating: Option<i64>,
    #[serde(default)]
    pub publication_year: Option<i64>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UpdateItemInput {
    pub title: Option<String>,
    pub author: Option<String>,
    #[serde(rename = "type")]
    pub item_type: Option<String>,
    pub status: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub cover_path: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub cover_preset: Option<Option<String>>,
    pub page_count: Option<i64>,
    pub current_page: Option<i64>,
    pub is_favorite: Option<i64>,
    pub notes: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub last_opened_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub source_url: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub rating: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub publication_year: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub started_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub finished_at: Option<Option<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SaveReadingProgressInput {
    pub item_id: String,
    pub current_page: f64,
    pub page_count: Option<f64>,
    pub mark_finished: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ItemFilePathsRow {
    pub id: String,
    pub file_path: String,
    pub cover_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FtsSearchResult {
    pub item: LibraryItem,
    pub rank: f64,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct NavigationCounts {
    pub inbox: i64,
    pub all: i64,
    pub favorites: i64,
    pub recent: i64,
    pub highlights: i64,
    pub notes: i64,
    pub due_flashcards: i64,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Shelf {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub category: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ShelfWithCount {
    #[serde(flatten)]
    pub shelf: Shelf,
    pub direct_item_count: i64,
    pub item_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CreateShelfInput {
    pub name: String,
    pub parent_id: Option<String>,
    pub category: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UpdateShelfInput {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub parent_id: Option<Option<String>>,
    pub category: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct TagWithCount {
    #[serde(flatten)]
    pub tag: Tag,
    pub item_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CreateTagInput {
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UpdateTagInput {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub color: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Highlight {
    pub id: String,
    pub item_id: String,
    pub quote_text: String,
    pub note_markdown: String,
    pub page_number: Option<i64>,
    pub location_cfi: Option<String>,
    pub color: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct HighlightWithItem {
    #[serde(flatten)]
    pub highlight: Highlight,
    pub item_title: String,
    pub item_author: String,
    pub item_type: String,
    pub item_file_format: String,
    pub item_file_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CreateHighlightInput {
    pub item_id: String,
    pub quote_text: String,
    pub note_markdown: Option<String>,
    pub page_number: Option<i64>,
    pub location_cfi: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UpdateHighlightInput {
    pub quote_text: Option<String>,
    pub note_markdown: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub page_number: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub location_cfi: Option<Option<String>>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Bookmark {
    pub id: String,
    pub item_id: String,
    pub page_number: i64,
    pub location_cfi: Option<String>,
    pub title: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BookmarkWithItem {
    #[serde(flatten)]
    pub bookmark: Bookmark,
    pub item_title: String,
    pub item_author: String,
    pub item_type: String,
    pub item_file_format: String,
    pub item_file_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CreateBookmarkInput {
    pub item_id: String,
    pub page_number: i64,
    pub location_cfi: Option<String>,
    pub title: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UpdateBookmarkInput {
    pub title: Option<String>,
    pub note: Option<String>,
    pub page_number: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub location_cfi: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct NoteWithItem {
    pub id: String,
    pub title: String,
    pub content: String,
    pub folder: String,
    pub item_id: Option<String>,
    pub is_pinned: i64,
    pub created_at: String,
    pub updated_at: String,
    pub tags: Vec<String>,
    pub item_title: Option<String>,
    pub item_author: Option<String>,
}

/// Lightweight note projection without full Markdown body for fast list scrolling.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct NoteMetaWithItem {
    pub id: String,
    pub title: String,
    pub snippet: String,
    pub folder: String,
    pub item_id: Option<String>,
    pub is_pinned: i64,
    pub created_at: String,
    pub updated_at: String,
    pub tags: Vec<String>,
    pub item_title: Option<String>,
    pub item_author: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct NoteBacklink {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CreateNoteInput {
    pub title: String,
    pub content: Option<String>,
    pub folder: Option<String>,
    pub tags: Option<Vec<String>>,
    pub item_id: Option<String>,
    pub is_pinned: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UpdateNoteInput {
    pub title: Option<String>,
    pub content: Option<String>,
    pub folder: Option<String>,
    pub tags: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub item_id: Option<Option<String>>,
    pub is_pinned: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StudySession {
    pub id: String,
    pub item_id: Option<String>,
    pub phase: String,
    pub planned_seconds: i64,
    pub duration_seconds: i64,
    pub completed: i64,
    pub started_at: String,
    pub ended_at: String,
    pub local_date: String,
    pub local_hour: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CreateStudySessionInput {
    pub item_id: Option<String>,
    pub phase: String,
    pub planned_seconds: f64,
    pub duration_seconds: f64,
    pub completed: bool,
    pub started_at: String,
    pub ended_at: String,
    pub local_date: String,
    pub local_hour: f64,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PomodoroBookOption {
    pub id: String,
    pub title: String,
    pub author: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ShelfProgressRow {
    pub id: String,
    pub name: String,
    pub total_count: i64,
    pub finished_count: i64,
}

// ============================================================================
// SQL-Aggregated Statistics DTOs (Phase 2)
// ============================================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReadingStatsTotals {
    pub total_items: i64,
    pub finished_count: i64,
    pub reading_count: i64,
    pub to_read_count: i64,
    pub inbox_count: i64,
    pub reference_count: i64,
    pub total_pages_read: i64,
    pub total_library_pages: i64,
    pub completion_rate: i64,
    pub average_active_progress: i64,
    pub total_highlights: i64,
    pub pdf_count: i64,
    pub epub_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReadingStatusCount {
    pub status: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReadingTypeCount {
    #[serde(rename = "type")]
    pub item_type: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReadingStatsSnapshot {
    pub totals: ReadingStatsTotals,
    pub by_status: Vec<ReadingStatusCount>,
    pub by_type: Vec<ReadingTypeCount>,
    pub in_progress_items: Vec<LibraryItem>,
    pub recently_finished: Vec<LibraryItem>,
    pub top_shelves: Vec<ShelfProgressRow>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ActivityBucketCount {
    pub key: String,
    pub added_count: i64,
    pub finished_count: i64,
    pub highlights_count: i64,
    pub notes_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ActivityStatsTotals {
    pub added: i64,
    pub finished: i64,
    pub highlights: i64,
    pub notes: i64,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ActivityStatsSqlPayload {
    pub range: String,
    pub buckets: Vec<ActivityBucketCount>,
    pub totals: ActivityStatsTotals,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StudyTopBook {
    pub item_id: String,
    pub title: String,
    pub author: String,
    pub focus_seconds: i64,
    pub sessions: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StudyHeatmapDay {
    pub date: String,
    pub focus_seconds: i64,
    pub sessions: i64,
    pub intensity: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StudyOverviewStats {
    pub range: String,
    pub total_sessions: i64,
    pub completed_sessions: i64,
    pub total_focus_seconds: i64,
    pub active_days: i64,
    pub current_streak_days: i64,
    pub longest_streak_days: i64,
    pub peak_hour: Option<i64>,
    pub top_book: Option<StudyTopBook>,
    pub heatmap_days: Vec<StudyHeatmapDay>,
    pub today_focus_seconds: i64,
    pub today_sessions: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StudyPeriodComparison {
    pub current_seconds: i64,
    pub previous_seconds: i64,
    pub current_sessions: i64,
    pub delta_percent: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StudyEvolutionSummary {
    pub today: StudyPeriodComparison,
    pub this_week: StudyPeriodComparison,
    pub this_month: StudyPeriodComparison,
    pub all_time_seconds: i64,
    pub all_time_sessions: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StudyEvolutionBucketRaw {
    pub key: String,
    pub focus_seconds: i64,
    pub cumulative_seconds: i64,
    pub sessions: i64,
    pub is_current_period: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StudyEvolutionBookBreakdown {
    pub item_id: Option<String>,
    pub title: String,
    pub author: String,
    pub focus_seconds: i64,
    pub sessions: i64,
    pub share_percent: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StudyEvolutionSqlPayload {
    pub granularity: String,
    pub summaries: StudyEvolutionSummary,
    pub buckets: Vec<StudyEvolutionBucketRaw>,
    pub period_total_seconds: i64,
    pub period_sessions: i64,
    pub average_bucket_seconds: i64,
    pub average_active_bucket_seconds: i64,
    pub best_bucket: Option<StudyEvolutionBucketRaw>,
    pub book_breakdown: Vec<StudyEvolutionBookBreakdown>,
}

// ============================================================================
// Flashcards DTOs
// ============================================================================

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Flashcard {
    pub id: String,
    pub highlight_id: Option<String>,
    pub item_id: Option<String>,
    pub card_type: String,
    pub front_markdown: String,
    pub back_markdown: String,
    pub source_quote: String,
    pub page_number: Option<i64>,
    pub highlight_color: Option<String>,
    pub state: String,
    pub due_date: String,
    pub interval_days: i64,
    pub ease_factor: f64,
    pub repetitions: i64,
    pub lapses: i64,
    pub is_suspended: i64,
    pub last_reviewed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FlashcardWithItem {
    #[serde(flatten)]
    pub card: Flashcard,
    pub item_title: Option<String>,
    pub item_author: Option<String>,
    pub item_file_format: Option<String>,
    pub item_file_path: Option<String>,
    pub rating_preview_days: [i64; 4],
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CreateFlashcardInput {
    pub highlight_id: Option<String>,
    pub item_id: Option<String>,
    pub card_type: Option<String>,
    pub front_markdown: String,
    pub back_markdown: Option<String>,
    pub source_quote: Option<String>,
    pub page_number: Option<i64>,
    pub highlight_color: Option<String>,
    pub due_date: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BulkCreateFlashcardsInput {
    pub highlight_ids: Vec<String>,
    pub card_type: Option<String>,
    pub due_date: String,
    pub skip_existing: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UpdateFlashcardInput {
    pub card_type: Option<String>,
    pub front_markdown: Option<String>,
    pub back_markdown: Option<String>,
    pub source_quote: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub page_number: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub highlight_color: Option<Option<String>>,
    pub is_suspended: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReviewFlashcardInput {
    pub id: String,
    pub rating: i64,
    pub local_date: String,
    pub review_duration_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReviewFlashcardResult {
    pub card: FlashcardWithItem,
    pub review_id: String,
    pub next_interval_days: i64,
    pub next_due_date: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FlashcardStatsSummary {
    pub total_cards: i64,
    pub due_today: i64,
    pub new_cards: i64,
    pub learning_cards: i64,
    pub mature_cards: i64,
    pub suspended_cards: i64,
    pub reviewed_today: i64,
    pub retention_rate_30d: f64,
    pub review_streak_days: i64,
    pub due_tomorrow: i64,
}

// ============================================================================
// Book Content Indexing & Search DTOs
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BookContentSectionInput {
    pub page_number: i64,
    pub section_title: Option<String>,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReplaceBookContentInput {
    pub item_id: String,
    pub sections: Vec<BookContentSectionInput>,
    pub status: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BookIndexStatus {
    pub item_id: String,
    pub status: String,
    pub section_count: i64,
    pub word_count: i64,
    pub error_message: String,
    pub indexed_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BookIndexSummary {
    pub total_local_books: i64,
    pub indexed_books: i64,
    pub empty_books: i64,
    pub error_books: i64,
    pub pending_books: i64,
    pub indexed_sample_books: i64,
    pub total_sections: i64,
    pub total_words: i64,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UnindexedBookCandidate {
    pub id: String,
    pub title: String,
    pub file_path: String,
    pub file_format: String,
    pub file_size: i64,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BookContentSearchHit {
    pub section_id: i64,
    pub item_id: String,
    pub item_title: String,
    pub item_author: String,
    pub item_type: String,
    pub item_file_format: String,
    pub item_file_path: String,
    pub item_cover_path: Option<String>,
    pub item_cover_preset: Option<String>,
    pub page_number: i64,
    pub section_title: String,
    pub snippet: String,
    pub rank: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BookContentSearchResponse {
    pub hits: Vec<BookContentSearchHit>,
    pub total_hits: i64,
    pub matched_books: i64,
}

// ============================================================================
// Sample Seed & Storage GC DTOs
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SeedSampleItemPayload {
    pub slug: String,
    pub title: String,
    pub author: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub status: String,
    pub file_format: String,
    pub page_count: i64,
    pub current_page: i64,
    pub notes: String,
    pub opened_at: Option<String>,
    #[serde(default)]
    pub rating: Option<i64>,
    #[serde(default)]
    pub publication_year: Option<i64>,
    #[serde(default)]
    pub started_at: Option<String>,
    pub shelves: Vec<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SeedSampleHighlightPayload {
    pub item_slug: String,
    pub quote_text: String,
    pub note_markdown: String,
    pub page_number: i64,
    pub color: String,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SeedSampleShelfPayload {
    pub key: String,
    pub name: String,
    pub parent_key: Option<String>,
    pub category: String,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SeedSampleTagPayload {
    pub key: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SeedSampleFlashcardPayload {
    pub item_slug: String,
    pub highlight_index: Option<usize>,
    pub card_type: String,
    pub front_markdown: String,
    pub back_markdown: String,
    pub source_quote: String,
    pub page_number: Option<i64>,
    pub highlight_color: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SeedSampleContentSectionPayload {
    pub item_slug: String,
    pub page_number: i64,
    pub section_title: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SeedSampleLibraryPayload {
    pub shelves: Vec<SeedSampleShelfPayload>,
    pub tags: Vec<SeedSampleTagPayload>,
    pub items: Vec<SeedSampleItemPayload>,
    pub highlights: Vec<SeedSampleHighlightPayload>,
    #[serde(default)]
    pub flashcards: Vec<SeedSampleFlashcardPayload>,
    #[serde(default)]
    pub content_sections: Vec<SeedSampleContentSectionPayload>,
    #[serde(default)]
    pub local_date: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct GcReport {
    #[cfg_attr(test, ts(type = "number"))]
    pub scanned_files: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub removed_files: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub freed_bytes: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub failed_files: u64,
}

// ============================================================================
// Consolidated Snapshot IPC Payloads
// ============================================================================

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct LibraryBootstrapPayload {
    pub shelves: Vec<ShelfWithCount>,
    pub tags: Vec<TagWithCount>,
    pub nav_counts: NavigationCounts,
    pub has_sample: bool,
    pub items: Vec<LibraryItemWithRelations>,
    pub counts_by_type: HashMap<String, i64>,
    pub counts_by_status: HashMap<String, i64>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct LibraryViewSnapshotPayload {
    pub items: Vec<LibraryItemWithRelations>,
    pub counts_by_type: HashMap<String, i64>,
    pub counts_by_status: HashMap<String, i64>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CommandPaletteSearchPayload {
    pub items: Vec<FtsSearchResult>,
    pub highlights: Vec<HighlightWithItem>,
    pub bookmarks: Vec<BookmarkWithItem>,
    pub book_content: BookContentSearchResponse,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StatsDashboardPayload {
    pub reading: ReadingStatsSnapshot,
    pub activity: ActivityStatsSqlPayload,
    pub study_overview: StudyOverviewStats,
    pub study_evolution: StudyEvolutionSqlPayload,
}

#[cfg(test)]
mod tests {
    use super::*;
    use ts_rs::{Config, TS};

    #[test]
    fn ts_rs_dto_declarations_compile() {
        let cfg = Config::default().with_large_int("number");
        let decls = [
            LibraryItem::decl(&cfg),
            LibraryItemWithRelations::decl(&cfg),
            ItemFilter::decl(&cfg),
            CreateItemInput::decl(&cfg),
            Shelf::decl(&cfg),
            Tag::decl(&cfg),
            HighlightWithItem::decl(&cfg),
            NoteWithItem::decl(&cfg),
            NoteMetaWithItem::decl(&cfg),
            ReadingStatsSnapshot::decl(&cfg),
            StudyEvolutionSqlPayload::decl(&cfg),
            FlashcardWithItem::decl(&cfg),
            ReviewFlashcardResult::decl(&cfg),
            FlashcardStatsSummary::decl(&cfg),
            BookIndexStatus::decl(&cfg),
            BookIndexSummary::decl(&cfg),
            UnindexedBookCandidate::decl(&cfg),
            BookContentSearchHit::decl(&cfg),
            BookContentSearchResponse::decl(&cfg),
            SeedSampleLibraryPayload::decl(&cfg),
            GcReport::decl(&cfg),
            LibraryBootstrapPayload::decl(&cfg),
            LibraryViewSnapshotPayload::decl(&cfg),
            CommandPaletteSearchPayload::decl(&cfg),
            StatsDashboardPayload::decl(&cfg),
        ];
        for decl in &decls {
            assert!(!decl.is_empty());
        }
        assert!(!NoteWithItem::decl(&cfg).contains("tags_json"));
        assert!(GcReport::decl(&cfg).contains("scannedFiles: number"));
    }
}
