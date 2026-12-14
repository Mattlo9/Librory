use crate::db::dto::{CreateStudySessionInput, PomodoroBookOption, StudySession};
use crate::db::repos::{
    clean_bounded_text, map_study_session, validate_pomodoro_phase, STUDY_SESSION_COLUMNS,
};
use crate::error::AppError;
use crate::validation::validate_iso_date_key;
use rusqlite::{params, Connection, Transaction};

pub fn insert_study_session(
    tx: &Transaction<'_>,
    input: CreateStudySessionInput,
) -> Result<StudySession, AppError> {
    validate_pomodoro_phase(&input.phase)?;
    if !input.planned_seconds.is_finite()
        || !input.duration_seconds.is_finite()
        || !input.local_hour.is_finite()
    {
        return Err(AppError::validation(
            "Valores numéricos de sesión Pomodoro inválidos.",
        ));
    }
    validate_iso_date_key(&input.local_date).map_err(AppError::validation)?;

    let planned_seconds = (input.planned_seconds.round() as i64).clamp(1, 86400);
    let duration_seconds = (input.duration_seconds.round() as i64).clamp(1, 86400);
    let local_hour = (input.local_hour.floor() as i64).clamp(0, 23);
    let completed = if input.completed { 1i64 } else { 0i64 };
    let started_at = clean_bounded_text(input.started_at.trim(), 64);
    let ended_at = clean_bounded_text(input.ended_at.trim(), 64);

    let mut resolved_item_id = input
        .item_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| clean_bounded_text(s, 80));

    if let Some(iid) = resolved_item_id.take() {
        let exists = tx
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE id = ?1)")
            .map_err(|err| AppError::from_sqlite("Error validando libro de sesión", err))?
            .query_row(params![&iid], |r| r.get::<_, i64>(0))
            .map(|v| v != 0)
            .map_err(|err| AppError::from_sqlite("Error validando libro de sesión", err))?;
        if exists {
            resolved_item_id = Some(iid);
        }
    }

    let id = uuid::Uuid::new_v4().to_string();
    let sql = format!(
        "INSERT INTO study_sessions (
            id, item_id, phase, planned_seconds, duration_seconds, completed,
            started_at, ended_at, local_date, local_hour
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         RETURNING {STUDY_SESSION_COLUMNS}"
    );
    let mut stmt = tx
        .prepare_cached(&sql)
        .map_err(|err| AppError::from_sqlite("Error preparando sesión Pomodoro", err))?;
    stmt.query_row(
        params![
            id,
            resolved_item_id,
            input.phase,
            planned_seconds,
            duration_seconds,
            completed,
            started_at,
            ended_at,
            input.local_date,
            local_hour,
        ],
        map_study_session,
    )
    .map_err(|err| AppError::from_sqlite("Error guardando sesión Pomodoro", err))
}

pub fn list_pomodoro_book_options(conn: &Connection) -> Result<Vec<PomodoroBookOption>, AppError> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT id, title, author, status
             FROM items
             ORDER BY CASE WHEN status = 'reading' THEN 0 ELSE 1 END,
                      COALESCE(last_opened_at, updated_at) DESC",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando opciones de libros", err))?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PomodoroBookOption {
                id: r.get(0)?,
                title: r.get(1)?,
                author: r.get(2)?,
                status: r.get(3)?,
            })
        })
        .map_err(|err| AppError::from_sqlite("Error consultando opciones de libros", err))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| AppError::from_sqlite("Error leyendo opciones de libros", err))?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn study_session_falls_back_to_null_when_item_id_is_missing() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, file_path, file_format)
                 VALUES ('book-1', 'Libro Existente', 'Autor', 'books/book-1.pdf', 'pdf')",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        let mk_input = |item_id: Option<&str>| CreateStudySessionInput {
            item_id: item_id.map(str::to_string),
            phase: "focus".to_string(),
            planned_seconds: 1500.0,
            duration_seconds: 1500.0,
            completed: true,
            started_at: "2026-12-13T10:00:00Z".to_string(),
            ended_at: "2026-12-13T10:25:00Z".to_string(),
            local_date: "2026-12-13".to_string(),
            local_hour: 10.0,
        };

        pool.with_write_tx(|tx| {
            let valid = insert_study_session(tx, mk_input(Some("book-1")))?;
            assert_eq!(valid.item_id.as_deref(), Some("book-1"));

            let missing = insert_study_session(tx, mk_input(Some("deleted-book-id")))?;
            assert!(missing.item_id.is_none());

            let blank = insert_study_session(tx, mk_input(Some("   ")))?;
            assert!(blank.item_id.is_none());
            Ok(())
        })
        .unwrap();
    }
}
