use crate::db::dto::{
    ActivityStatsSqlPayload, BulkCreateFlashcardsInput, CreateFlashcardInput, CreateNoteInput,
    CreateStudySessionInput, FlashcardStatsSummary, FlashcardWithItem, NoteBacklink,
    NoteMetaWithItem, NoteWithItem, PomodoroBookOption, ReadingStatsSnapshot, ReviewFlashcardInput,
    ReviewFlashcardResult, StudyEvolutionSqlPayload, StudyOverviewStats, StudySession,
    UpdateFlashcardInput, UpdateNoteInput,
};
use crate::db::{repos, DbState};
use crate::error::AppError;

// ============================================================================
// Note Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_notes_meta(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<NoteMetaWithItem>, AppError> {
    state.run_read(repos::notes::list_notes_meta).await
}

#[tauri::command]
pub async fn db_list_notes_with_items(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<NoteWithItem>, AppError> {
    state.run_read(repos::notes::list_notes_with_items).await
}

#[tauri::command]
pub async fn db_count_notes_by_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
) -> Result<i64, AppError> {
    state
        .run_read(move |conn| repos::notes::count_notes_by_item(conn, &item_id))
        .await
}

#[tauri::command]
pub async fn db_list_notes_by_item(
    state: tauri::State<'_, DbState>,
    item_id: String,
) -> Result<Vec<NoteWithItem>, AppError> {
    state
        .run_read(move |conn| repos::notes::list_notes_by_item(conn, &item_id))
        .await
}

#[tauri::command]
pub async fn db_get_note_by_id(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<Option<NoteWithItem>, AppError> {
    state
        .run_read(move |conn| repos::notes::get_note_by_id(conn, &id))
        .await
}

#[tauri::command]
pub async fn db_list_note_backlinks(
    state: tauri::State<'_, DbState>,
    exclude_id: String,
    title: String,
) -> Result<Vec<NoteBacklink>, AppError> {
    state
        .run_read(move |conn| repos::notes::list_note_backlinks(conn, &exclude_id, &title))
        .await
}

#[tauri::command]
pub async fn db_search_notes_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    folder: Option<String>,
    item_id: Option<String>,
    unlinked_only: Option<bool>,
    limit: Option<i64>,
) -> Result<Vec<NoteMetaWithItem>, AppError> {
    state
        .run_read(move |conn| {
            repos::notes::search_notes_fts(
                conn,
                &query,
                folder.as_deref(),
                item_id.as_deref(),
                unlinked_only.unwrap_or(false),
                limit,
            )
        })
        .await
}

#[tauri::command]
pub async fn db_create_note(
    state: tauri::State<'_, DbState>,
    input: CreateNoteInput,
) -> Result<NoteWithItem, AppError> {
    let prepared = repos::notes::prepare_note_insert(input);
    state
        .run_write_tx(move |tx| repos::notes::insert_prepared_note(tx, prepared))
        .await
}

#[tauri::command]
pub async fn db_update_note(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateNoteInput,
) -> Result<Option<NoteWithItem>, AppError> {
    state
        .run_write_tx(move |tx| repos::notes::update_note(tx, &id, patch))
        .await
}

#[tauri::command]
pub async fn db_delete_note(state: tauri::State<'_, DbState>, id: String) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::notes::delete_note(conn, &id))
        .await
}

// ============================================================================
// Flashcards & SRS Commands
// ============================================================================

#[tauri::command]
pub async fn db_list_flashcards_with_items(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<FlashcardWithItem>, AppError> {
    state
        .run_read(repos::flashcards::list_flashcards_with_items)
        .await
}

#[tauri::command]
pub async fn db_list_due_flashcards(
    state: tauri::State<'_, DbState>,
    local_date: String,
    item_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<FlashcardWithItem>, AppError> {
    state
        .run_read(move |conn| {
            repos::flashcards::list_due_flashcards(conn, &local_date, item_id.as_deref(), limit)
        })
        .await
}

#[tauri::command]
pub async fn db_list_flashcard_highlight_ids(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<String>, AppError> {
    state
        .run_read(repos::flashcards::list_flashcard_highlight_ids)
        .await
}

#[tauri::command]
pub async fn db_search_flashcards_fts(
    state: tauri::State<'_, DbState>,
    query: String,
    item_id: Option<String>,
    card_type: Option<String>,
    status: Option<String>,
    local_date: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<FlashcardWithItem>, AppError> {
    state
        .run_read(move |conn| {
            repos::flashcards::search_flashcards_fts(
                conn,
                &query,
                repos::flashcards::FlashcardFtsFilters {
                    item_id: item_id.as_deref(),
                    card_type: card_type.as_deref(),
                    status: status.as_deref(),
                    local_date: local_date.as_deref(),
                },
                limit,
            )
        })
        .await
}

#[tauri::command]
pub async fn db_create_flashcard(
    state: tauri::State<'_, DbState>,
    input: CreateFlashcardInput,
) -> Result<FlashcardWithItem, AppError> {
    state
        .run_write_tx(move |tx| repos::flashcards::create_flashcard(tx, input))
        .await
}

#[tauri::command]
pub async fn db_bulk_create_flashcards_from_highlights(
    state: tauri::State<'_, DbState>,
    input: BulkCreateFlashcardsInput,
) -> Result<Vec<FlashcardWithItem>, AppError> {
    state
        .run_write_tx(move |tx| {
            repos::flashcards::bulk_create_flashcards_from_highlights(tx, input)
        })
        .await
}

#[tauri::command]
pub async fn db_update_flashcard(
    state: tauri::State<'_, DbState>,
    id: String,
    patch: UpdateFlashcardInput,
) -> Result<Option<FlashcardWithItem>, AppError> {
    let prepared = repos::flashcards::prepare_flashcard_update(patch)?;
    state
        .run_write_tx(move |tx| repos::flashcards::apply_flashcard_update(tx, &id, prepared))
        .await
}

#[tauri::command]
pub async fn db_reset_flashcard_progress(
    state: tauri::State<'_, DbState>,
    id: String,
    local_date: String,
) -> Result<Option<FlashcardWithItem>, AppError> {
    state
        .run_write_tx(move |tx| repos::flashcards::reset_flashcard_progress(tx, &id, &local_date))
        .await
}

#[tauri::command]
pub async fn db_delete_flashcard(
    state: tauri::State<'_, DbState>,
    id: String,
) -> Result<(), AppError> {
    state
        .run_write(move |conn| repos::flashcards::delete_flashcard(conn, &id))
        .await
}

#[tauri::command]
pub async fn db_review_flashcard(
    state: tauri::State<'_, DbState>,
    input: ReviewFlashcardInput,
) -> Result<ReviewFlashcardResult, AppError> {
    state
        .run_write_tx(move |tx| repos::flashcards::review_flashcard(tx, input))
        .await
}

#[tauri::command]
pub async fn db_get_flashcard_stats(
    state: tauri::State<'_, DbState>,
    local_date: String,
) -> Result<FlashcardStatsSummary, AppError> {
    state
        .run_read_tx(move |tx| repos::flashcards::get_flashcard_stats(tx, &local_date))
        .await
}

// ============================================================================
// Study Session & SQL-Aggregated Stats Commands
// ============================================================================

#[tauri::command]
pub async fn db_create_study_session(
    state: tauri::State<'_, DbState>,
    input: CreateStudySessionInput,
) -> Result<StudySession, AppError> {
    state
        .run_write_tx(move |tx| repos::study::insert_study_session(tx, input))
        .await
}

#[tauri::command]
pub async fn db_list_pomodoro_book_options(
    state: tauri::State<'_, DbState>,
) -> Result<Vec<PomodoroBookOption>, AppError> {
    state
        .run_read(repos::study::list_pomodoro_book_options)
        .await
}

#[tauri::command]
pub async fn db_get_reading_stats(
    state: tauri::State<'_, DbState>,
) -> Result<ReadingStatsSnapshot, AppError> {
    state.run_read_tx(repos::stats::get_reading_stats).await
}

#[tauri::command]
pub async fn db_get_activity_stats(
    state: tauri::State<'_, DbState>,
    range: String,
    local_date: String,
) -> Result<ActivityStatsSqlPayload, AppError> {
    state
        .run_read_tx(move |tx| repos::stats::get_activity_stats(tx, &range, &local_date))
        .await
}

#[tauri::command]
pub async fn db_get_study_overview_stats(
    state: tauri::State<'_, DbState>,
    range: String,
    local_date: String,
) -> Result<StudyOverviewStats, AppError> {
    state
        .run_read_tx(move |tx| repos::stats::get_study_overview_stats(tx, &range, &local_date))
        .await
}

#[tauri::command]
pub async fn db_get_study_evolution_stats(
    state: tauri::State<'_, DbState>,
    granularity: String,
    local_date: String,
) -> Result<StudyEvolutionSqlPayload, AppError> {
    state
        .run_read_tx(move |tx| {
            repos::stats::get_study_evolution_stats(tx, &granularity, &local_date)
        })
        .await
}
