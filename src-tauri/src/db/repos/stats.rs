use crate::db::dto::{
    ActivityBucketCount, ActivityStatsSqlPayload, ActivityStatsTotals, LibraryItem,
    ReadingStatsSnapshot, ReadingStatsTotals, ReadingStatusCount, ReadingTypeCount,
    ShelfProgressRow, StudyEvolutionBookBreakdown, StudyEvolutionBucketRaw,
    StudyEvolutionSqlPayload, StudyEvolutionSummary, StudyHeatmapDay, StudyOverviewStats,
    StudyPeriodComparison, StudyTopBook,
};
use crate::db::repos::{map_library_item, ITEMS_COLUMNS};
use crate::error::AppError;
use crate::time;
use rusqlite::{params, Transaction};
use std::collections::HashMap;

const ITEM_STATUSES: &[&str] = &["inbox", "to_read", "reading", "reference", "finished"];
const ITEM_TYPES: &[&str] = &["book", "summary", "article", "paper", "course", "unsorted"];

struct ReadingStatsAgg {
    total_items: i64,
    finished_count: i64,
    reading_count: i64,
    to_read_count: i64,
    inbox_count: i64,
    reference_count: i64,
    book_count: i64,
    summary_count: i64,
    article_count: i64,
    paper_count: i64,
    course_count: i64,
    unsorted_count: i64,
    pdf_count: i64,
    epub_count: i64,
    total_pages_read: i64,
    total_library_pages: i64,
    avg_progress_raw: Option<f64>,
    total_highlights: i64,
}

pub fn get_reading_stats(tx: &Transaction<'_>) -> Result<ReadingStatsSnapshot, AppError> {
    let agg = tx
        .prepare_cached(
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN status = 'finished' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN status = 'reading' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN status = 'to_read' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN status = 'inbox' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN status = 'reference' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN type = 'book' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN type = 'summary' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN type = 'article' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN type = 'paper' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN type = 'course' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN type = 'unsorted' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN file_format = 'pdf' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN file_format = 'epub' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(
                    CASE
                        WHEN status = 'finished' AND page_count > 0 THEN page_count
                        WHEN page_count > 0 THEN MIN(MAX(0, current_page), page_count)
                        ELSE MAX(0, current_page)
                    END
                ), 0),
                COALESCE(SUM(MAX(0, page_count)), 0),
                AVG(
                    CASE
                        WHEN status = 'reading' AND page_count > 0
                        THEN MIN(100, ROUND(CAST(MAX(0, current_page) AS REAL) * 100.0 / page_count))
                        ELSE NULL
                    END
                ),
                (SELECT COUNT(*) FROM highlights)
             FROM items",
        )
        .map_err(|err| AppError::from_sqlite("Error preparando estadísticas de lectura", err))?
        .query_row([], |r| {
            Ok(ReadingStatsAgg {
                total_items: r.get(0)?,
                finished_count: r.get(1)?,
                reading_count: r.get(2)?,
                to_read_count: r.get(3)?,
                inbox_count: r.get(4)?,
                reference_count: r.get(5)?,
                book_count: r.get(6)?,
                summary_count: r.get(7)?,
                article_count: r.get(8)?,
                paper_count: r.get(9)?,
                course_count: r.get(10)?,
                unsorted_count: r.get(11)?,
                pdf_count: r.get(12)?,
                epub_count: r.get(13)?,
                total_pages_read: r.get(14)?,
                total_library_pages: r.get(15)?,
                avg_progress_raw: r.get(16)?,
                total_highlights: r.get(17)?,
            })
        })
        .map_err(|err| AppError::from_sqlite("Error consultando estadísticas de lectura", err))?;

    let completion_rate = if agg.total_items > 0 {
        ((agg.finished_count as f64 / agg.total_items as f64) * 100.0).round() as i64
    } else {
        0
    };
    let average_active_progress = agg.avg_progress_raw.map(|v| v.round() as i64).unwrap_or(0);

    let in_progress_items: Vec<LibraryItem> = {
        let sql = format!(
            "SELECT {ITEMS_COLUMNS}
             FROM items
             WHERE status = 'reading' OR (status != 'finished' AND current_page > 0)
             ORDER BY COALESCE(last_opened_at, updated_at) DESC
             LIMIT 6"
        );
        let mut stmt = tx
            .prepare_cached(&sql)
            .map_err(|err| AppError::from_sqlite("Error preparando lecturas activas", err))?;
        let rows = stmt
            .query_map([], map_library_item)
            .map_err(|err| AppError::from_sqlite("Error consultando lecturas activas", err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo lecturas activas", err))?
    };

    let recently_finished: Vec<LibraryItem> = {
        let sql = format!(
            "SELECT {ITEMS_COLUMNS}
             FROM items
             WHERE status = 'finished'
             ORDER BY COALESCE(finished_at, updated_at) DESC
             LIMIT 6"
        );
        let mut stmt = tx
            .prepare_cached(&sql)
            .map_err(|err| AppError::from_sqlite("Error preparando libros terminados", err))?;
        let rows = stmt
            .query_map([], map_library_item)
            .map_err(|err| AppError::from_sqlite("Error consultando libros terminados", err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo libros terminados", err))?
    };

    let top_shelves: Vec<ShelfProgressRow> = {
        let mut stmt = tx
            .prepare_cached(
                "SELECT s.id, s.name, COUNT(*) AS total_count,
                        SUM(CASE WHEN i.status = 'finished' THEN 1 ELSE 0 END) AS finished_count
                 FROM shelves s
                 INNER JOIN item_shelves ishf ON ishf.shelf_id = s.id
                 INNER JOIN items i ON i.id = ishf.item_id
                 GROUP BY s.id
                 ORDER BY total_count DESC, s.name COLLATE NOCASE ASC
                 LIMIT 6",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando top de estanterías", err))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ShelfProgressRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    total_count: r.get(2)?,
                    finished_count: r.get(3)?,
                })
            })
            .map_err(|err| AppError::from_sqlite("Error consultando top de estanterías", err))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|err| AppError::from_sqlite("Error leyendo top de estanterías", err))?
    };

    let status_counts = [
        agg.inbox_count,
        agg.to_read_count,
        agg.reading_count,
        agg.reference_count,
        agg.finished_count,
    ];
    let by_status = ITEM_STATUSES
        .iter()
        .zip(status_counts.iter())
        .map(|(status, &count)| ReadingStatusCount {
            status: (*status).to_string(),
            count,
        })
        .collect();

    let type_counts = [
        agg.book_count,
        agg.summary_count,
        agg.article_count,
        agg.paper_count,
        agg.course_count,
        agg.unsorted_count,
    ];
    let by_type = ITEM_TYPES
        .iter()
        .zip(type_counts.iter())
        .map(|(item_type, &count)| ReadingTypeCount {
            item_type: (*item_type).to_string(),
            count,
        })
        .collect();

    Ok(ReadingStatsSnapshot {
        totals: ReadingStatsTotals {
            total_items: agg.total_items,
            finished_count: agg.finished_count,
            reading_count: agg.reading_count,
            to_read_count: agg.to_read_count,
            inbox_count: agg.inbox_count,
            reference_count: agg.reference_count,
            total_pages_read: agg.total_pages_read,
            total_library_pages: agg.total_library_pages,
            completion_rate,
            average_active_progress,
            total_highlights: agg.total_highlights,
            pdf_count: agg.pdf_count,
            epub_count: agg.epub_count,
        },
        by_status,
        by_type,
        in_progress_items,
        recently_finished,
        top_shelves,
    })
}

fn shift_year_month(year: i64, month: i64, delta_months: i64) -> (i64, i64) {
    let total_months = (year * 12 + (month - 1)) + delta_months;
    let next_year = total_months.div_euclid(12);
    let next_month = total_months.rem_euclid(12) + 1;
    (next_year, next_month)
}

fn collect_group_counts(
    tx: &Transaction<'_>,
    sql: &str,
    since_iso: &str,
) -> Result<HashMap<String, i64>, AppError> {
    let mut map = HashMap::new();
    let mut stmt = tx
        .prepare_cached(sql)
        .map_err(|err| AppError::from_sqlite("Error preparando agregación de actividad", err))?;
    let rows = stmt
        .query_map(params![since_iso], |r| {
            Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?))
        })
        .map_err(|err| AppError::from_sqlite("Error ejecutando agregación de actividad", err))?;
    for row in rows {
        let (maybe_key, count) =
            row.map_err(|err| AppError::from_sqlite("Error leyendo bucket de actividad", err))?;
        if let Some(key) = maybe_key {
            map.insert(key, count);
        }
    }
    Ok(map)
}

pub fn get_activity_stats(
    tx: &Transaction<'_>,
    range: &str,
    today_local_date: &str,
) -> Result<ActivityStatsSqlPayload, AppError> {
    let (today_year, today_month, _) = time::parse_iso_ymd(today_local_date)?;
    let today_days = time::parse_iso_date_to_days(today_local_date)?;

    let (bucket_keys, since_iso, is_monthly) = match range {
        "7d" => {
            let mut keys = Vec::with_capacity(7);
            for offset in -6..=0 {
                keys.push(time::days_to_iso_date(today_days + offset)?);
            }
            let cutoff_day = time::days_to_iso_date(today_days - 8)?;
            (keys, format!("{cutoff_day}T00:00:00.000Z"), false)
        }
        "30d" => {
            let mut keys = Vec::with_capacity(30);
            for offset in -29..=0 {
                keys.push(time::days_to_iso_date(today_days + offset)?);
            }
            let cutoff_day = time::days_to_iso_date(today_days - 31)?;
            (keys, format!("{cutoff_day}T00:00:00.000Z"), false)
        }
        "6m" => {
            let mut keys = Vec::with_capacity(6);
            for offset in -5..=0 {
                let (y, m) = shift_year_month(today_year, today_month, offset);
                keys.push(format!("{y:04}-{m:02}"));
            }
            let (cutoff_y, cutoff_m) = shift_year_month(today_year, today_month, -6);
            (
                keys,
                format!("{cutoff_y:04}-{cutoff_m:02}-01T00:00:00.000Z"),
                true,
            )
        }
        _ => {
            return Err(AppError::validation(
                "Rango de actividad inválido (esperado 7d, 30d o 6m).",
            ))
        }
    };

    let (added_map, finished_map, highlights_map, notes_map) = if is_monthly {
        (
            collect_group_counts(
                tx,
                "SELECT strftime('%Y-%m', created_at, 'localtime') AS k, COUNT(*)
                 FROM items WHERE created_at >= ?1 GROUP BY k",
                &since_iso,
            )?,
            collect_group_counts(
                tx,
                "SELECT strftime('%Y-%m', COALESCE(finished_at, updated_at), 'localtime') AS k, COUNT(*)
                 FROM items
                 WHERE status = 'finished' AND COALESCE(finished_at, updated_at) >= ?1
                 GROUP BY k",
                &since_iso,
            )?,
            collect_group_counts(
                tx,
                "SELECT strftime('%Y-%m', created_at, 'localtime') AS k, COUNT(*)
                 FROM highlights WHERE created_at >= ?1 GROUP BY k",
                &since_iso,
            )?,
            collect_group_counts(
                tx,
                "SELECT strftime('%Y-%m', created_at, 'localtime') AS k, COUNT(*)
                 FROM notes WHERE created_at >= ?1 GROUP BY k",
                &since_iso,
            )?,
        )
    } else {
        (
            collect_group_counts(
                tx,
                "SELECT date(created_at, 'localtime') AS k, COUNT(*)
                 FROM items WHERE created_at >= ?1 GROUP BY k",
                &since_iso,
            )?,
            collect_group_counts(
                tx,
                "SELECT date(COALESCE(finished_at, updated_at), 'localtime') AS k, COUNT(*)
                 FROM items
                 WHERE status = 'finished' AND COALESCE(finished_at, updated_at) >= ?1
                 GROUP BY k",
                &since_iso,
            )?,
            collect_group_counts(
                tx,
                "SELECT date(created_at, 'localtime') AS k, COUNT(*)
                 FROM highlights WHERE created_at >= ?1 GROUP BY k",
                &since_iso,
            )?,
            collect_group_counts(
                tx,
                "SELECT date(created_at, 'localtime') AS k, COUNT(*)
                 FROM notes WHERE created_at >= ?1 GROUP BY k",
                &since_iso,
            )?,
        )
    };

    let mut totals = ActivityStatsTotals {
        added: 0,
        finished: 0,
        highlights: 0,
        notes: 0,
        total: 0,
    };
    let mut buckets = Vec::with_capacity(bucket_keys.len());
    for key in bucket_keys {
        let added_count = added_map.get(&key).copied().unwrap_or(0);
        let finished_count = finished_map.get(&key).copied().unwrap_or(0);
        let highlights_count = highlights_map.get(&key).copied().unwrap_or(0);
        let notes_count = notes_map.get(&key).copied().unwrap_or(0);
        totals.added += added_count;
        totals.finished += finished_count;
        totals.highlights += highlights_count;
        totals.notes += notes_count;
        buckets.push(ActivityBucketCount {
            key,
            added_count,
            finished_count,
            highlights_count,
            notes_count,
        });
    }
    totals.total = totals.added + totals.finished + totals.highlights + totals.notes;

    Ok(ActivityStatsSqlPayload {
        range: range.to_string(),
        buckets,
        totals,
    })
}

fn compute_heatmap_intensity(focus_seconds: i64) -> i64 {
    if focus_seconds <= 0 {
        0
    } else if focus_seconds < 1500 {
        1
    } else if focus_seconds < 3000 {
        2
    } else if focus_seconds < 5400 {
        3
    } else {
        4
    }
}

pub fn get_study_overview_stats(
    tx: &Transaction<'_>,
    range: &str,
    today_local_date: &str,
) -> Result<StudyOverviewStats, AppError> {
    let today_days = time::parse_iso_date_to_days(today_local_date)?;
    let range_start_date: Option<String> = match range {
        "all" => None,
        "30d" => Some(time::days_to_iso_date(today_days - 29)?),
        "7d" => Some(time::days_to_iso_date(today_days - 6)?),
        _ => {
            return Err(AppError::validation(
                "Rango de estudio inválido (esperado all, 30d o 7d).",
            ))
        }
    };

    // Single covering scan over `idx_study_sessions_focus_covering` (local_date ASC, local_hour,
    // duration_seconds, completed, item_id) replacing 4 separate scans of `study_sessions`.
    let mut total_sessions = 0i64;
    let mut completed_sessions = 0i64;
    let mut total_focus_seconds = 0i64;
    let mut active_days = 0i64;
    let mut last_range_active_date: Option<String> = None;
    let mut by_hour_sec = [0i64; 24];
    let mut by_hour_cnt = [0i64; 24];
    let mut by_item: HashMap<String, (i64, i64)> = HashMap::new();
    let mut day_totals: HashMap<i64, (i64, i64)> = HashMap::new();
    let mut active_day_numbers: Vec<i64> = Vec::new();
    let mut last_cached_date = String::new();
    let mut last_cached_days: Option<i64> = None;
    let mut last_global_active_day: Option<i64> = None;

    {
        let mut stmt = tx
            .prepare_cached(
                "SELECT local_date, local_hour, duration_seconds, completed, item_id
                 FROM study_sessions
                 WHERE phase = 'focus' AND local_date <= ?1
                 ORDER BY local_date ASC",
            )
            .map_err(|err| {
                AppError::from_sqlite("Error preparando estadísticas de estudio", err)
            })?;
        let mut rows = stmt.query(params![today_local_date]).map_err(|err| {
            AppError::from_sqlite("Error consultando estadísticas de estudio", err)
        })?;
        while let Some(r) = rows
            .next()
            .map_err(|err| AppError::from_sqlite("Error leyendo sesión de estudio", err))?
        {
            let local_date: String = r
                .get(0)
                .map_err(|err| AppError::from_sqlite("Error leyendo fecha de estudio", err))?;
            let local_hour: i64 = r
                .get(1)
                .map_err(|err| AppError::from_sqlite("Error leyendo hora de estudio", err))?;
            let duration_seconds: i64 = r
                .get(2)
                .map_err(|err| AppError::from_sqlite("Error leyendo duración de estudio", err))?;
            let completed: i64 = r
                .get(3)
                .map_err(|err| AppError::from_sqlite("Error leyendo estado de estudio", err))?;
            let item_id: Option<String> = r
                .get(4)
                .map_err(|err| AppError::from_sqlite("Error leyendo recurso de estudio", err))?;

            let dur = duration_seconds.max(0);
            let in_range = range_start_date
                .as_deref()
                .is_none_or(|start| local_date.as_str() >= start);

            if in_range {
                total_sessions += 1;
                if completed == 1 {
                    completed_sessions += 1;
                }
                total_focus_seconds += dur;
                if dur > 0 {
                    if last_range_active_date.as_deref() != Some(local_date.as_str()) {
                        active_days += 1;
                        last_range_active_date = Some(local_date.clone());
                    }
                    if (0..24).contains(&local_hour) {
                        let idx = local_hour as usize;
                        by_hour_sec[idx] += dur;
                        by_hour_cnt[idx] += 1;
                    }
                    if let Some(iid) = item_id {
                        let entry = by_item.entry(iid).or_insert((0, 0));
                        entry.0 += dur;
                        entry.1 += 1;
                    }
                }
            }

            if dur > 0 {
                let parsed_days = if local_date == last_cached_date {
                    last_cached_days
                } else {
                    let parsed = time::parse_iso_date_to_days(&local_date).ok();
                    last_cached_date.clone_from(&local_date);
                    last_cached_days = parsed;
                    parsed
                };
                if let Some(days) = parsed_days {
                    let entry = day_totals.entry(days).or_insert((0, 0));
                    entry.0 += dur;
                    entry.1 += 1;
                    if last_global_active_day != Some(days) {
                        active_day_numbers.push(days);
                        last_global_active_day = Some(days);
                    }
                }
            }
        }
    }

    let mut peak_hour: Option<i64> = None;
    let mut best_hour_key = (0i64, 0i64);
    for hour in 0..24usize {
        let sec = by_hour_sec[hour];
        let cnt = by_hour_cnt[hour];
        if cnt > 0 && (peak_hour.is_none() || (sec, cnt) > best_hour_key) {
            peak_hour = Some(hour as i64);
            best_hour_key = (sec, cnt);
        }
    }

    let top_book: Option<StudyTopBook> = if by_item.is_empty() {
        None
    } else {
        let mut best_key = (-1i64, -1i64);
        let mut candidates: Vec<(String, i64, i64)> = Vec::new();
        for (iid, (sec, cnt)) in by_item {
            if (sec, cnt) > best_key {
                best_key = (sec, cnt);
                candidates.clear();
                candidates.push((iid, sec, cnt));
            } else if (sec, cnt) == best_key {
                candidates.push((iid, sec, cnt));
            }
        }
        let mut resolved: Option<StudyTopBook> = None;
        if candidates.len() == 1 {
            let (iid, sec, cnt) = candidates.pop().unwrap();
            let mut stmt = tx
                .prepare_cached("SELECT title, author FROM items WHERE id = ?1 LIMIT 1")
                .map_err(|err| AppError::from_sqlite("Error preparando recurso principal", err))?;
            let mut rows = stmt
                .query(params![iid])
                .map_err(|err| AppError::from_sqlite("Error consultando recurso principal", err))?;
            if let Some(r) = rows
                .next()
                .map_err(|err| AppError::from_sqlite("Error leyendo recurso principal", err))?
            {
                resolved = Some(StudyTopBook {
                    item_id: iid,
                    title: r.get(0).map_err(|e| AppError::from_sqlite("top book", e))?,
                    author: r.get(1).map_err(|e| AppError::from_sqlite("top book", e))?,
                    focus_seconds: sec,
                    sessions: cnt,
                });
            }
        } else {
            let ids: Vec<&str> = candidates.iter().map(|(id, _, _)| id.as_str()).collect();
            let ids_json = serde_json::to_string(&ids)
                .map_err(|_| AppError::internal("Error serializando IDs de recurso principal."))?;
            let mut stats_by_id: HashMap<String, (i64, i64)> = candidates
                .into_iter()
                .map(|(id, s, c)| (id, (s, c)))
                .collect();
            let mut stmt = tx
                .prepare_cached(
                    "SELECT id, title, author FROM items
                     WHERE id IN (SELECT value FROM json_each(?1))
                     ORDER BY title COLLATE NOCASE ASC",
                )
                .map_err(|err| AppError::from_sqlite("Error preparando recurso principal", err))?;
            let mut rows = stmt
                .query(params![ids_json])
                .map_err(|err| AppError::from_sqlite("Error consultando recurso principal", err))?;
            if let Some(r) = rows
                .next()
                .map_err(|err| AppError::from_sqlite("Error leyendo recurso principal", err))?
            {
                let iid: String = r.get(0).map_err(|e| AppError::from_sqlite("top book", e))?;
                let (sec, cnt) = stats_by_id.remove(&iid).unwrap_or(best_key);
                resolved = Some(StudyTopBook {
                    item_id: iid,
                    title: r.get(1).map_err(|e| AppError::from_sqlite("top book", e))?,
                    author: r.get(2).map_err(|e| AppError::from_sqlite("top book", e))?,
                    focus_seconds: sec,
                    sessions: cnt,
                });
            }
        }
        resolved
    };

    let current_streak_days = if day_totals.is_empty() {
        0
    } else {
        let mut cursor = if day_totals.contains_key(&today_days) {
            Some(today_days)
        } else if day_totals.contains_key(&(today_days - 1)) {
            Some(today_days - 1)
        } else {
            None
        };
        let mut streak = 0i64;
        while let Some(day) = cursor {
            if !day_totals.contains_key(&day) || streak >= 3660 {
                break;
            }
            streak += 1;
            cursor = Some(day - 1);
        }
        streak
    };

    let mut longest_streak_days = 0i64;
    let mut running = 0i64;
    let mut prev_day: Option<i64> = None;
    for day in active_day_numbers {
        if let Some(prev) = prev_day {
            running = if day == prev + 1 { running + 1 } else { 1 };
        } else {
            running = 1;
        }
        if running > longest_streak_days {
            longest_streak_days = running;
        }
        prev_day = Some(day);
    }

    let today_weekday_mon0 = time::days_to_weekday_mon0(today_days);
    let current_week_monday = today_days - today_weekday_mon0;
    let grid_start = current_week_monday - 52 * 7;
    let span = (today_days - grid_start + 1).max(0) as usize;
    let mut heatmap_days = Vec::with_capacity(span);
    for d in grid_start..=today_days {
        let key = time::days_to_iso_date(d)?;
        let (focus_seconds, sessions) = day_totals.get(&d).copied().unwrap_or((0, 0));
        heatmap_days.push(StudyHeatmapDay {
            date: key,
            focus_seconds,
            sessions,
            intensity: compute_heatmap_intensity(focus_seconds),
        });
    }

    let (today_focus_seconds, today_sessions) =
        day_totals.get(&today_days).copied().unwrap_or((0, 0));

    Ok(StudyOverviewStats {
        range: range.to_string(),
        total_sessions,
        completed_sessions,
        total_focus_seconds,
        active_days,
        current_streak_days,
        longest_streak_days,
        peak_hour,
        top_book,
        heatmap_days,
        today_focus_seconds,
        today_sessions,
    })
}

fn compute_delta_percent(current: i64, previous: i64) -> Option<i64> {
    if previous <= 0 {
        None
    } else {
        Some((((current - previous) as f64 / previous as f64) * 100.0).round() as i64)
    }
}

pub fn get_study_evolution_stats(
    tx: &Transaction<'_>,
    granularity: &str,
    today_local_date: &str,
) -> Result<StudyEvolutionSqlPayload, AppError> {
    let (today_year, today_month, _) = time::parse_iso_ymd(today_local_date)?;
    let today_days = time::parse_iso_date_to_days(today_local_date)?;

    let yesterday_key = time::days_to_iso_date(today_days - 1)?;
    let today_weekday_mon0 = time::days_to_weekday_mon0(today_days);
    let week_start_days = today_days - today_weekday_mon0;
    let this_week_start = time::days_to_iso_date(week_start_days)?;
    let prev_week_start = time::days_to_iso_date(week_start_days - 7)?;
    let prev_week_end = time::days_to_iso_date(week_start_days - 1)?;

    let this_month_start = format!("{today_year:04}-{today_month:02}-01");
    let (prev_m_year, prev_m) = shift_year_month(today_year, today_month, -1);
    let prev_month_start = format!("{prev_m_year:04}-{prev_m:02}-01");
    let prev_month_last_day = time::days_in_month(prev_m_year, prev_m);
    let prev_month_end = format!("{prev_m_year:04}-{prev_m:02}-{prev_month_last_day:02}");

    let min_allowed_year = (today_year - 25).max(2000);
    let min_allowed_date = format!("{min_allowed_year:04}-01-01");

    #[derive(Clone, Copy)]
    enum EvoGranularity {
        Day14,
        Day30,
        Week12,
        Month12,
        Year,
    }

    let (evo_kind, known_defs, known_period_start): (
        EvoGranularity,
        Vec<(String, bool)>,
        Option<String>,
    ) = match granularity {
        "day14" => {
            let mut defs = Vec::with_capacity(14);
            for offset in -13..=0 {
                let d = time::days_to_iso_date(today_days + offset)?;
                defs.push((d, offset == 0));
            }
            let start = defs[0].0.clone();
            (EvoGranularity::Day14, defs, Some(start))
        }
        "day30" => {
            let mut defs = Vec::with_capacity(30);
            for offset in -29..=0 {
                let d = time::days_to_iso_date(today_days + offset)?;
                defs.push((d, offset == 0));
            }
            let start = defs[0].0.clone();
            (EvoGranularity::Day30, defs, Some(start))
        }
        "week12" => {
            let mut defs = Vec::with_capacity(12);
            for w in (-11..=0).map(|i| i * 7) {
                let monday = time::days_to_iso_date(week_start_days + w)?;
                defs.push((monday, w == 0));
            }
            let start = defs[0].0.clone();
            (EvoGranularity::Week12, defs, Some(start))
        }
        "month12" => {
            let mut defs = Vec::with_capacity(12);
            for offset in -11..=0 {
                let (y, m) = shift_year_month(today_year, today_month, offset);
                defs.push((format!("{y:04}-{m:02}"), offset == 0));
            }
            let start = format!("{}-01", defs[0].0);
            (EvoGranularity::Month12, defs, Some(start))
        }
        "year" => (EvoGranularity::Year, Vec::new(), None),
        _ => {
            return Err(AppError::validation(
                "Granularidad de evolución inválida (day14, day30, week12, month12 o year).",
            ))
        }
    };

    // Single covering scan over `idx_study_sessions_focus_covering` replacing 4 scans.
    let mut earliest_date: Option<String> = None;
    let mut today_sec = 0i64;
    let mut today_ses = 0i64;
    let mut yest_sec = 0i64;
    let mut this_w_sec = 0i64;
    let mut this_w_ses = 0i64;
    let mut prev_w_sec = 0i64;
    let mut this_m_sec = 0i64;
    let mut this_m_ses = 0i64;
    let mut prev_m_sec = 0i64;
    let mut all_time_seconds = 0i64;
    let mut all_time_sessions = 0i64;
    let mut bucket_totals: HashMap<String, (i64, i64)> = HashMap::new();
    let mut by_book: HashMap<Option<String>, (i64, i64)> = HashMap::new();

    let mut last_week_date = String::new();
    let mut last_week_key = String::new();

    {
        let mut stmt = tx
            .prepare_cached(
                "SELECT local_date, duration_seconds, item_id
                 FROM study_sessions
                 WHERE phase = 'focus' AND local_date <= ?1
                 ORDER BY local_date ASC",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando evolución de estudio", err))?;
        let mut rows = stmt
            .query(params![today_local_date])
            .map_err(|err| AppError::from_sqlite("Error consultando evolución de estudio", err))?;
        while let Some(r) = rows
            .next()
            .map_err(|err| AppError::from_sqlite("Error leyendo sesión de evolución", err))?
        {
            let local_date: String = r
                .get(0)
                .map_err(|err| AppError::from_sqlite("Error leyendo fecha de evolución", err))?;
            let duration_seconds: i64 = r
                .get(1)
                .map_err(|err| AppError::from_sqlite("Error leyendo duración de evolución", err))?;
            let item_id: Option<String> = r
                .get(2)
                .map_err(|err| AppError::from_sqlite("Error leyendo recurso de evolución", err))?;

            if earliest_date.is_none() {
                earliest_date = Some(local_date.clone());
            }

            let dur = duration_seconds.max(0);
            all_time_seconds += dur;
            all_time_sessions += 1;

            let d_str = local_date.as_str();
            if d_str == today_local_date {
                today_sec += dur;
                today_ses += 1;
            } else if d_str == yesterday_key.as_str() {
                yest_sec += dur;
            }
            if d_str >= this_week_start.as_str() {
                this_w_sec += dur;
                this_w_ses += 1;
            } else if d_str >= prev_week_start.as_str() && d_str <= prev_week_end.as_str() {
                prev_w_sec += dur;
            }
            if d_str >= this_month_start.as_str() {
                this_m_sec += dur;
                this_m_ses += 1;
            } else if d_str >= prev_month_start.as_str() && d_str <= prev_month_end.as_str() {
                prev_m_sec += dur;
            }

            let lower_bound = known_period_start
                .as_deref()
                .unwrap_or(min_allowed_date.as_str());
            if d_str >= lower_bound {
                let bucket_key = match evo_kind {
                    EvoGranularity::Day14 | EvoGranularity::Day30 => Some(d_str.to_string()),
                    EvoGranularity::Week12 => {
                        if d_str != last_week_date.as_str() {
                            last_week_date.clone_from(&local_date);
                            last_week_key = time::parse_iso_date_to_days(d_str)
                                .ok()
                                .and_then(|days| {
                                    time::days_to_iso_date(days - time::days_to_weekday_mon0(days))
                                        .ok()
                                })
                                .unwrap_or_default();
                        }
                        if last_week_key.is_empty() {
                            None
                        } else {
                            Some(last_week_key.clone())
                        }
                    }
                    EvoGranularity::Month12 => d_str.get(..7).map(str::to_string),
                    EvoGranularity::Year => d_str.get(..4).map(str::to_string),
                };
                if let Some(k) = bucket_key {
                    let entry = bucket_totals.entry(k).or_insert((0, 0));
                    entry.0 += dur;
                    entry.1 += 1;
                }
                if dur > 0 {
                    let entry = by_book.entry(item_id).or_insert((0, 0));
                    entry.0 += dur;
                    entry.1 += 1;
                }
            }
        }
    }

    let earliest_year = earliest_date
        .as_deref()
        .and_then(|d| time::parse_iso_ymd(d).ok())
        .map(|(y, _, _)| y.max(min_allowed_year))
        .unwrap_or(today_year);

    let bucket_defs: Vec<(String, bool)> = match evo_kind {
        EvoGranularity::Year => {
            let start_year = earliest_year.min(today_year - 2).max(min_allowed_year);
            let mut defs = Vec::new();
            for y in start_year..=today_year {
                defs.push((format!("{y:04}"), y == today_year));
            }
            defs
        }
        _ => known_defs,
    };

    let summaries = StudyEvolutionSummary {
        today: StudyPeriodComparison {
            current_seconds: today_sec,
            previous_seconds: yest_sec,
            current_sessions: today_ses,
            delta_percent: compute_delta_percent(today_sec, yest_sec),
        },
        this_week: StudyPeriodComparison {
            current_seconds: this_w_sec,
            previous_seconds: prev_w_sec,
            current_sessions: this_w_ses,
            delta_percent: compute_delta_percent(this_w_sec, prev_w_sec),
        },
        this_month: StudyPeriodComparison {
            current_seconds: this_m_sec,
            previous_seconds: prev_m_sec,
            current_sessions: this_m_ses,
            delta_percent: compute_delta_percent(this_m_sec, prev_m_sec),
        },
        all_time_seconds,
        all_time_sessions,
    };

    let mut running_cumulative = 0i64;
    let mut period_sessions = 0i64;
    let mut active_buckets = 0i64;
    let mut best_bucket: Option<StudyEvolutionBucketRaw> = None;
    let mut buckets = Vec::with_capacity(bucket_defs.len());

    for (key, is_current_period) in bucket_defs {
        let (focus_seconds, sessions) = bucket_totals.get(&key).copied().unwrap_or((0, 0));
        running_cumulative += focus_seconds;
        period_sessions += sessions;
        if focus_seconds > 0 {
            active_buckets += 1;
        }
        let item = StudyEvolutionBucketRaw {
            key,
            focus_seconds,
            cumulative_seconds: running_cumulative,
            sessions,
            is_current_period,
        };
        if item.focus_seconds > 0
            && best_bucket
                .as_ref()
                .is_none_or(|b| item.focus_seconds > b.focus_seconds)
        {
            best_bucket = Some(item.clone());
        }
        buckets.push(item);
    }

    let period_total_seconds = running_cumulative;
    let average_bucket_seconds = if buckets.is_empty() {
        0
    } else {
        (period_total_seconds as f64 / buckets.len() as f64).round() as i64
    };
    let average_active_bucket_seconds = if active_buckets > 0 {
        (period_total_seconds as f64 / active_buckets as f64).round() as i64
    } else {
        0
    };

    // Resolve item metadata only for the distinct non-null item_ids present in `by_book`.
    let non_null_ids: Vec<&str> = by_book.keys().filter_map(|k| k.as_deref()).collect();
    let mut item_meta: HashMap<String, (String, String)> =
        HashMap::with_capacity(non_null_ids.len());
    if !non_null_ids.is_empty() {
        let ids_json = serde_json::to_string(&non_null_ids)
            .map_err(|_| AppError::internal("Error serializando IDs de desglose."))?;
        let mut stmt = tx
            .prepare_cached(
                "SELECT id, title, author FROM items WHERE id IN (SELECT value FROM json_each(?1))",
            )
            .map_err(|err| AppError::from_sqlite("Error preparando metadatos de desglose", err))?;
        let rows = stmt
            .query_map(params![ids_json], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|err| AppError::from_sqlite("Error consultando metadatos de desglose", err))?;
        for row in rows {
            let (id, title, author) = row
                .map_err(|err| AppError::from_sqlite("Error leyendo metadato de desglose", err))?;
            item_meta.insert(id, (title, author));
        }
    }

    let mut raw_books: Vec<(Option<String>, String, String, i64, i64)> =
        Vec::with_capacity(by_book.len());
    let mut breakdown_total = 0i64;
    for (item_id, (sec, cnt)) in by_book {
        let (title, author) = match item_id.as_deref() {
            None => ("Estudio libre".to_string(), String::new()),
            Some(id) => item_meta
                .get(id)
                .cloned()
                .unwrap_or_else(|| ("Recurso eliminado".to_string(), String::new())),
        };
        breakdown_total += sec;
        raw_books.push((item_id, title, author, sec, cnt));
    }
    raw_books.sort_by(|a, b| {
        b.3.cmp(&a.3)
            .then_with(|| b.4.cmp(&a.4))
            .then_with(|| a.1.to_ascii_lowercase().cmp(&b.1.to_ascii_lowercase()))
    });

    let denom = if breakdown_total > 0 {
        breakdown_total
    } else {
        1
    };
    let mut book_breakdown: Vec<StudyEvolutionBookBreakdown> = raw_books
        .iter()
        .take(6)
        .map(
            |(item_id, title, author, sec, cnt)| StudyEvolutionBookBreakdown {
                item_id: item_id.clone(),
                title: title.clone(),
                author: author.clone(),
                focus_seconds: *sec,
                sessions: *cnt,
                share_percent: ((*sec as f64 / denom as f64) * 1000.0).round() / 10.0,
            },
        )
        .collect();

    if raw_books.len() > 6 {
        let mut other_sec = 0i64;
        let mut other_cnt = 0i64;
        for (_, _, _, sec, cnt) in raw_books.iter().skip(6) {
            other_sec += *sec;
            other_cnt += *cnt;
        }
        book_breakdown.push(StudyEvolutionBookBreakdown {
            item_id: None,
            title: "Otros recursos".to_string(),
            author: String::new(),
            focus_seconds: other_sec,
            sessions: other_cnt,
            share_percent: ((other_sec as f64 / denom as f64) * 1000.0).round() / 10.0,
        });
    }

    Ok(StudyEvolutionSqlPayload {
        granularity: granularity.to_string(),
        summaries,
        buckets,
        period_total_seconds,
        period_sessions,
        average_bucket_seconds,
        average_active_bucket_seconds,
        best_bucket,
        book_breakdown,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DbPool;

    #[test]
    fn sql_stats_enforce_future_exclusion_finished_at_and_overview_evolution_parity() {
        let pool = DbPool::open_in_memory().unwrap();
        pool.with_write(|conn| {
            conn.execute(
                "INSERT INTO items (id, title, author, type, status, file_path, file_format, page_count, current_page, finished_at, created_at, updated_at)
                 VALUES
                   ('b1', 'Libro A', 'Autor A', 'book', 'finished', 'books/b1.pdf', 'pdf', 200, 200, '2026-12-10T12:00:00.000Z', '2026-12-01T12:00:00.000Z', '2026-12-14T12:00:00.000Z'),
                   ('b2', 'Libro B', 'Autor B', 'paper', 'reading', 'books/b2.pdf', 'pdf', 100, 50, NULL, '2026-12-14T12:00:00.000Z', '2026-12-14T12:00:00.000Z')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO study_sessions (id, item_id, phase, planned_seconds, duration_seconds, completed, started_at, ended_at, local_date, local_hour)
                 VALUES
                   ('s1', 'b1', 'focus', 1500, 1500, 1, '2026-12-14T10:00:00Z', '2026-12-14T10:25:00Z', '2026-12-14', 10),
                   ('s2', NULL, 'focus', 900, 900, 1, '2026-12-13T09:00:00Z', '2026-12-13T09:15:00Z', '2026-12-13', 9),
                   ('s_break', 'b1', 'short_break', 300, 300, 1, '2026-12-14T10:25:00Z', '2026-12-14T10:30:00Z', '2026-12-14', 10),
                   ('s_future', 'b1', 'focus', 1500, 1500, 1, '2099-01-01T10:00:00Z', '2099-01-01T10:25:00Z', '2099-01-01', 10),
                   ('s_old', 'b2', 'focus', 600, 600, 1, '1995-05-01T10:00:00Z', '1995-05-01T10:10:00Z', '1995-05-01', 10)",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        pool.with_read_tx(|tx| {
            let reading = get_reading_stats(tx)?;
            assert_eq!(reading.totals.total_items, 2);
            assert_eq!(reading.totals.finished_count, 1);
            assert_eq!(reading.totals.total_pages_read, 250);
            assert_eq!(reading.totals.completion_rate, 50);

            // Activity uses frozen `finished_at` (2026-12-10), NOT `updated_at` (2026-12-14)
            let activity = get_activity_stats(tx, "7d", "2026-12-14")?;
            assert_eq!(activity.buckets.len(), 7);
            let dec10 = activity
                .buckets
                .iter()
                .find(|b| b.key == "2026-12-10")
                .unwrap();
            let dec14 = activity
                .buckets
                .iter()
                .find(|b| b.key == "2026-12-14")
                .unwrap();
            assert_eq!(dec10.finished_count, 1);
            assert_eq!(dec14.finished_count, 0);

            let overview = get_study_overview_stats(tx, "all", "2026-12-14")?;
            // Excludes s_future (2099) & s_break -> 1500 + 900 + 600 = 3000s, 3 sessions
            assert_eq!(overview.total_focus_seconds, 3000);
            assert_eq!(overview.total_sessions, 3);
            assert_eq!(overview.current_streak_days, 2);
            assert_eq!(overview.today_focus_seconds, 1500);
            assert!(overview.heatmap_days.len() >= 365);

            let evolution = get_study_evolution_stats(tx, "day14", "2026-12-14")?;
            assert_eq!(evolution.buckets.len(), 14);
            // Future row excluded from all_time too!
            assert_eq!(evolution.summaries.all_time_seconds, 3000);
            assert_eq!(evolution.summaries.all_time_sessions, 3);
            assert_eq!(evolution.summaries.today.current_seconds, 1500);
            assert_eq!(evolution.period_total_seconds, 2400);
            // Includes free study in bookBreakdown
            assert!(evolution
                .book_breakdown
                .iter()
                .any(|b| b.item_id.is_none() && b.title == "Estudio libre"));

            let year_evo = get_study_evolution_stats(tx, "year", "2026-12-14")?;
            assert!(year_evo.buckets.len() <= 26);
            assert!(year_evo.buckets.len() >= 3);

            // Verify week12 / month12 / 30d / 7d single-pass parity and covering index usage
            let week_evo = get_study_evolution_stats(tx, "week12", "2026-12-14")?;
            assert_eq!(week_evo.buckets.len(), 12);
            assert_eq!(week_evo.period_total_seconds, 2400);
            assert_eq!(week_evo.buckets.last().unwrap().focus_seconds, 1500);

            let month_evo = get_study_evolution_stats(tx, "month12", "2026-12-14")?;
            assert_eq!(month_evo.buckets.len(), 12);
            assert_eq!(month_evo.period_total_seconds, 2400);

            let overview_7d = get_study_overview_stats(tx, "7d", "2026-12-14")?;
            assert_eq!(overview_7d.total_focus_seconds, 2400);
            assert_eq!(overview_7d.total_sessions, 2);
            assert_eq!(overview_7d.active_days, 2);
            assert_eq!(overview_7d.peak_hour, Some(10));
            assert_eq!(overview_7d.top_book.as_ref().unwrap().item_id, "b1");

            // Confirm covering index is valid and usable with no temp B-tree sort
            let mut plan_stmt = tx
                .prepare(
                    "EXPLAIN QUERY PLAN
                     SELECT local_date, local_hour, duration_seconds, completed, item_id
                     FROM study_sessions INDEXED BY idx_study_sessions_focus_covering
                     WHERE phase = 'focus' AND local_date <= ?1
                     ORDER BY local_date ASC",
                )
                .unwrap();
            let details: Vec<String> = plan_stmt
                .query_map(["2026-12-14"], |r| r.get::<_, String>(3))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            assert!(
                details
                    .iter()
                    .any(|d| d.contains("COVERING INDEX idx_study_sessions_focus_covering")),
                "expected covering index in query plan, got: {details:?}"
            );
            assert!(
                !details.iter().any(|d| d.contains("TEMP B-TREE")),
                "expected no temp B-tree sort with covering index, got: {details:?}"
            );
            Ok(())
        })
        .unwrap();
    }
}
