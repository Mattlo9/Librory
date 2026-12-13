pub const MIN_EASE_FACTOR: f64 = 1.3;
pub const MAX_EASE_FACTOR: f64 = 3.5;
pub const DEFAULT_EASE_FACTOR: f64 = 2.5;
pub const MAX_INTERVAL_DAYS: i64 = 3650;

#[derive(Debug, Clone, PartialEq)]
pub struct SrsCardState {
    pub state: String,
    pub repetitions: i64,
    pub interval_days: i64,
    pub ease_factor: f64,
    pub lapses: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SrsScheduleOutcome {
    pub next_state: String,
    pub next_repetitions: i64,
    pub next_interval_days: i64,
    pub next_ease_factor: f64,
    pub next_lapses: i64,
    pub next_due_date: String,
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Parses a strict `YYYY-MM-DD` local date key into days since Unix epoch (1970-01-01)
/// using Howard Hinnant's civil calendar algorithm.
pub fn parse_iso_date_to_days(iso_date: &str) -> Result<i64, String> {
    let bytes = iso_date.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Err("Formato de fecha inválido (esperado YYYY-MM-DD).".to_string());
    }
    if !bytes[0..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return Err("Formato de fecha inválido (dígitos esperados).".to_string());
    }

    let year: i64 = iso_date[0..4]
        .parse()
        .map_err(|_| "Año de fecha inválido.".to_string())?;
    let month: i64 = iso_date[5..7]
        .parse()
        .map_err(|_| "Mes de fecha inválido.".to_string())?;
    let day: i64 = iso_date[8..10]
        .parse()
        .map_err(|_| "Día de fecha inválido.".to_string())?;

    if !(1970..=2200).contains(&year) || !(1..=12).contains(&month) {
        return Err("Fecha fuera de rango válido.".to_string());
    }
    let max_day = days_in_month(year, month);
    if !(1..=max_day).contains(&day) {
        return Err("Día inválido para el mes especificado.".to_string());
    }

    let y_adj = if month <= 2 { year - 1 } else { year };
    let era = y_adj.div_euclid(400);
    let yoe = y_adj.rem_euclid(400) as u64;
    let m_adj = (if month > 2 { month - 3 } else { month + 9 }) as u64;
    let doy = (153 * m_adj + 2) / 5 + (day as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Ok(era * 146_097 + (doe as i64) - 719_468)
}

/// Formats days since Unix epoch (1970-01-01) back into `YYYY-MM-DD`.
pub fn days_to_iso_date(days: i64) -> String {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };

    format!("{year:04}-{month:02}-{day:02}")
}

pub fn add_days_to_iso_date(iso_date: &str, delta_days: i64) -> Result<String, String> {
    let base_days = parse_iso_date_to_days(iso_date)?;
    let target_days = base_days
        .checked_add(delta_days)
        .ok_or_else(|| "Desbordamiento calculando próxima fecha de repaso.".to_string())?;
    Ok(days_to_iso_date(target_days))
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn clamp_ease(value: f64) -> f64 {
    if !value.is_finite() {
        return DEFAULT_EASE_FACTOR;
    }
    round2(value.clamp(MIN_EASE_FACTOR, MAX_EASE_FACTOR))
}

fn compute_good_interval(repetitions: i64, interval_days: i64, ef: f64) -> i64 {
    if repetitions <= 0 {
        return 2;
    }
    let base = interval_days.max(1);
    let hard_floor = (((base as f64) * 1.2).round() as i64).max(base + 1);
    let raw = ((base as f64) * ef).round() as i64;
    if repetitions == 1 {
        raw.max(6).max(hard_floor + 1).min(MAX_INTERVAL_DAYS)
    } else {
        raw.max(hard_floor + 1).min(MAX_INTERVAL_DAYS)
    }
}

/// Computes the next SM-2 scheduling state for a card given a rating (`1=Again`, `2=Hard`, `3=Good`, `4=Easy`).
pub fn compute_sm2_review(
    current: &SrsCardState,
    rating: i64,
    today_local_date: &str,
) -> Result<SrsScheduleOutcome, String> {
    if !(1..=4).contains(&rating) {
        return Err("Calificación de repaso inválida (debe ser entre 1 y 4).".to_string());
    }

    let ef = if current.ease_factor.is_finite() {
        current.ease_factor.clamp(MIN_EASE_FACTOR, MAX_EASE_FACTOR)
    } else {
        DEFAULT_EASE_FACTOR
    };
    let reps = current.repetitions.max(0);
    let interval = current.interval_days.max(0);
    let lapses = current.lapses.max(0);

    let (next_state, next_repetitions, next_interval_days, next_ease_factor, next_lapses) =
        match rating {
            1 => {
                // Otra vez: reset repetitions, due today, increment lapses if already graduated.
                let next_ease = clamp_ease(ef - 0.20);
                let add_lapse = if current.state == "review" || current.state == "relearning" {
                    1
                } else {
                    0
                };
                let state = if current.state == "new" || current.state == "learning" {
                    "learning"
                } else {
                    "relearning"
                };
                (state.to_string(), 0, 0, next_ease, lapses + add_lapse)
            }
            2 => {
                // Difícil
                let next_ease = clamp_ease(ef - 0.15);
                if reps == 0 {
                    ("learning".to_string(), 1, 1, next_ease, lapses)
                } else {
                    let base = interval.max(1);
                    let next_int = (((base as f64) * 1.2).round() as i64)
                        .max(base + 1)
                        .min(MAX_INTERVAL_DAYS);
                    ("review".to_string(), reps + 1, next_int, next_ease, lapses)
                }
            }
            3 => {
                // Bien
                let next_ease = clamp_ease(ef);
                let next_int = compute_good_interval(reps, interval, ef);
                let next_reps = if reps == 0 {
                    1
                } else if reps == 1 {
                    2
                } else {
                    reps + 1
                };
                ("review".to_string(), next_reps, next_int, next_ease, lapses)
            }
            4 => {
                // Fácil
                let next_ease = clamp_ease(ef + 0.15);
                if reps == 0 {
                    ("review".to_string(), 2, 4, next_ease, lapses)
                } else if reps == 1 {
                    let good_int = compute_good_interval(reps, interval, ef);
                    let next_int = (((good_int as f64) * 1.3).round() as i64)
                        .max(good_int + 2)
                        .min(MAX_INTERVAL_DAYS);
                    ("review".to_string(), 2, next_int, next_ease, lapses)
                } else {
                    let base = interval.max(1);
                    let good_int = compute_good_interval(reps, interval, ef);
                    let next_int = (((base as f64) * ef * 1.3).round() as i64)
                        .max(good_int + 1)
                        .min(MAX_INTERVAL_DAYS);
                    ("review".to_string(), reps + 1, next_int, next_ease, lapses)
                }
            }
            _ => unreachable!(),
        };

    let next_due_date = add_days_to_iso_date(today_local_date, next_interval_days)?;

    Ok(SrsScheduleOutcome {
        next_state,
        next_repetitions,
        next_interval_days,
        next_ease_factor,
        next_lapses,
        next_due_date,
    })
}

/// Computes the consecutive daily review streak given distinct local dates ordered descending (`YYYY-MM-DD`).
/// Counts a streak starting today, or ending yesterday if today has no reviews yet.
pub fn compute_review_streak(distinct_desc_dates: &[String], today_local_date: &str) -> i64 {
    let Ok(today_days) = parse_iso_date_to_days(today_local_date) else {
        return 0;
    };

    let mut expected_day: Option<i64> = None;
    let mut streak = 0i64;

    for date_str in distinct_desc_dates {
        let Ok(day) = parse_iso_date_to_days(date_str) else {
            continue;
        };
        if day > today_days {
            continue;
        }
        match expected_day {
            None => {
                if day == today_days || day == today_days - 1 {
                    streak = 1;
                    expected_day = Some(day - 1);
                } else {
                    break;
                }
            }
            Some(expected) => {
                if day == expected {
                    streak += 1;
                    expected_day = Some(day - 1);
                } else if day > expected {
                    continue;
                } else {
                    break;
                }
            }
        }
    }

    streak
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_adds_calendar_dates_across_leap_years() {
        assert_eq!(parse_iso_date_to_days("1970-01-01").unwrap(), 0);
        assert_eq!(days_to_iso_date(0), "1970-01-01");
        assert_eq!(
            add_days_to_iso_date("2024-02-28", 1).unwrap(),
            "2024-02-29"
        );
        assert_eq!(
            add_days_to_iso_date("2026-02-28", 1).unwrap(),
            "2026-03-01"
        );
        assert_eq!(
            add_days_to_iso_date("2026-12-31", 1).unwrap(),
            "2027-01-01"
        );
        assert!(parse_iso_date_to_days("2026-02-29").is_err());
        assert!(parse_iso_date_to_days("2026-13-01").is_err());
    }

    #[test]
    fn sm2_preserves_strict_rating_order_and_bounds() {
        let new_card = SrsCardState {
            state: "new".to_string(),
            repetitions: 0,
            interval_days: 0,
            ease_factor: 2.5,
            lapses: 0,
        };
        let r1 = compute_sm2_review(&new_card, 1, "2026-12-12").unwrap();
        let r2 = compute_sm2_review(&new_card, 2, "2026-12-12").unwrap();
        let r3 = compute_sm2_review(&new_card, 3, "2026-12-12").unwrap();
        let r4 = compute_sm2_review(&new_card, 4, "2026-12-12").unwrap();

        assert!(r1.next_interval_days < r2.next_interval_days);
        assert!(r2.next_interval_days < r3.next_interval_days);
        assert!(r3.next_interval_days < r4.next_interval_days);
        assert_eq!(r1.next_lapses, 0);
        assert_eq!(r1.next_state, "learning");
        assert_eq!(r2.next_state, "learning");
        assert_eq!(r3.next_state, "review");
        assert_eq!(r4.next_state, "review");

        let review_card = SrsCardState {
            state: "review".to_string(),
            repetitions: 3,
            interval_days: 15,
            ease_factor: 1.3,
            lapses: 1,
        };
        let m1 = compute_sm2_review(&review_card, 1, "2026-12-12").unwrap();
        let m2 = compute_sm2_review(&review_card, 2, "2026-12-12").unwrap();
        let m3 = compute_sm2_review(&review_card, 3, "2026-12-12").unwrap();
        let m4 = compute_sm2_review(&review_card, 4, "2026-12-12").unwrap();

        assert!(m1.next_interval_days < m2.next_interval_days);
        assert!(m2.next_interval_days < m3.next_interval_days);
        assert!(m3.next_interval_days < m4.next_interval_days);
        assert_eq!(m1.next_lapses, 2);
        assert_eq!(m1.next_state, "relearning");
        assert_eq!(m1.next_ease_factor, MIN_EASE_FACTOR);
    }

    #[test]
    fn streak_counts_today_or_yesterday_chains() {
        let dates = vec![
            "2026-12-12".to_string(),
            "2026-12-11".to_string(),
            "2026-12-10".to_string(),
            "2026-12-08".to_string(),
        ];
        assert_eq!(compute_review_streak(&dates, "2026-12-12"), 3);
        assert_eq!(compute_review_streak(&dates, "2026-12-13"), 3);
        assert_eq!(compute_review_streak(&dates, "2026-12-14"), 0);
    }
}
