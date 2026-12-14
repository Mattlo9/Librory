use crate::error::AppError;
use std::time::{SystemTime, UNIX_EPOCH};

pub const MIN_CALENDAR_YEAR: i64 = 1970;
pub const MAX_CALENDAR_YEAR: i64 = 2200;
const DAYS_1970_TO_2200_MAX: i64 = 84_370; // 2200-12-31 is 84370 days since 1970-01-01
const DAYS_1900_MIN: i64 = -25_567; // 1900-01-01
const DAYS_2300_MAX: i64 = 120_895; // 2300-12-31

pub fn is_leap_year(year: i64) -> bool {
    (year.rem_euclid(4) == 0 && year.rem_euclid(100) != 0) || year.rem_euclid(400) == 0
}

pub fn days_in_month(year: i64, month: i64) -> i64 {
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

/// Parses a strict `YYYY-MM-DD` key into `(year, month, day)`.
pub fn parse_iso_ymd(iso_date: &str) -> Result<(i64, i64, i64), AppError> {
    let bytes = iso_date.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Err(AppError::validation(
            "Formato de fecha inválido (esperado YYYY-MM-DD).",
        ));
    }
    if !bytes[0..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return Err(AppError::validation(
            "Formato de fecha inválido (dígitos esperados).",
        ));
    }

    let year: i64 = iso_date[0..4]
        .parse()
        .map_err(|_| AppError::validation("Año de fecha inválido."))?;
    let month: i64 = iso_date[5..7]
        .parse()
        .map_err(|_| AppError::validation("Mes de fecha inválido."))?;
    let day: i64 = iso_date[8..10]
        .parse()
        .map_err(|_| AppError::validation("Día de fecha inválido."))?;

    if !(MIN_CALENDAR_YEAR..=MAX_CALENDAR_YEAR).contains(&year) || !(1..=12).contains(&month) {
        return Err(AppError::validation("Fecha fuera de rango válido."));
    }
    let max_day = days_in_month(year, month);
    if !(1..=max_day).contains(&day) {
        return Err(AppError::validation(
            "Día inválido para el mes especificado.",
        ));
    }

    Ok((year, month, day))
}

/// Converts a Gregorian `(year, month, day)` tuple into days since 1970-01-01
/// using Howard Hinnant's civil calendar algorithm.
pub fn ymd_to_days(year: i64, month: i64, day: i64) -> Result<i64, AppError> {
    if !(1900..=2300).contains(&year) || !(1..=12).contains(&month) {
        return Err(AppError::validation("Fecha fuera de rango válido."));
    }
    let max_day = days_in_month(year, month);
    if !(1..=max_day).contains(&day) {
        return Err(AppError::validation(
            "Día inválido para el mes especificado.",
        ));
    }

    let y_adj = if month <= 2 { year - 1 } else { year };
    let era = y_adj.div_euclid(400);
    let yoe = y_adj.rem_euclid(400) as u64;
    let m_adj = (if month > 2 { month - 3 } else { month + 9 }) as u64;
    let doy = (153 * m_adj + 2) / 5 + (day as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Ok(era * 146_097 + (doe as i64) - 719_468)
}

/// Parses a strict `YYYY-MM-DD` local date key into days since Unix epoch (`1970-01-01`).
pub fn parse_iso_date_to_days(iso_date: &str) -> Result<i64, AppError> {
    let (year, month, day) = parse_iso_ymd(iso_date)?;
    ymd_to_days(year, month, day)
}

/// Converts days since `1970-01-01` back into `(year, month, day)` with overflow guards.
pub fn days_to_ymd(days: i64) -> Result<(i64, i64, i64), AppError> {
    if !(DAYS_1900_MIN..=DAYS_2300_MAX).contains(&days) {
        return Err(AppError::validation(
            "Fecha resultante fuera de rango válido.",
        ));
    }
    let z = days
        .checked_add(719_468)
        .ok_or_else(|| AppError::validation("Desbordamiento calculando fecha."))?;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64)
        .checked_add(era * 400)
        .ok_or_else(|| AppError::validation("Desbordamiento calculando año."))?;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as i64;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as i64;
    let year = if month <= 2 { y + 1 } else { y };
    Ok((year, month, day))
}

/// Formats days since Unix epoch (`1970-01-01`) into `YYYY-MM-DD`, rejecting years outside `1900..=2300`.
pub fn days_to_iso_date(days: i64) -> Result<String, AppError> {
    let (year, month, day) = days_to_ymd(days)?;
    Ok(format!("{year:04}-{month:02}-{day:02}"))
}

/// Adds signed days to a validated `YYYY-MM-DD` date using checked arithmetic.
pub fn add_days_to_iso_date(iso_date: &str, delta_days: i64) -> Result<String, AppError> {
    let base_days = parse_iso_date_to_days(iso_date)?;
    let target_days = base_days
        .checked_add(delta_days)
        .ok_or_else(|| AppError::validation("Desbordamiento calculando fecha."))?;
    if target_days > DAYS_2300_MAX || target_days < DAYS_1900_MIN {
        return Err(AppError::validation(
            "La fecha calculada excede los límites admitidos.",
        ));
    }
    days_to_iso_date(target_days)
}

/// Validates that an ISO date key strictly falls in `1970-01-01..=2200-12-31`.
pub fn is_days_in_strict_range(days: i64) -> bool {
    (0..=DAYS_1970_TO_2200_MAX).contains(&days)
}

/// Returns Monday-first day of week (`0 = Monday, ..., 6 = Sunday`) for days since `1970-01-01`.
/// Note: `1970-01-01` was Thursday (`3`).
pub fn days_to_weekday_mon0(days: i64) -> i64 {
    (days + 3).rem_euclid(7)
}

/// Formats the current UTC timestamp as `YYYY-MM-DDTHH:MM:SS.mmmZ`.
pub fn utc_now_iso() -> String {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_unix_millis_iso(duration.as_secs(), duration.subsec_millis())
}

pub fn format_unix_millis_iso(total_secs: u64, millis: u32) -> String {
    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    let (year, month, day) = days_to_ymd(days).unwrap_or((1970, 1, 1));
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_adds_calendar_dates_across_leap_years() {
        assert_eq!(parse_iso_date_to_days("1970-01-01").unwrap(), 0);
        assert_eq!(days_to_iso_date(0).unwrap(), "1970-01-01");
        assert_eq!(add_days_to_iso_date("2024-02-28", 1).unwrap(), "2024-02-29");
        assert_eq!(add_days_to_iso_date("2026-02-28", 1).unwrap(), "2026-03-01");
        assert_eq!(add_days_to_iso_date("2026-12-31", 1).unwrap(), "2027-01-01");
        assert_eq!(
            add_days_to_iso_date("1970-01-01", -29).unwrap(),
            "1969-12-03"
        );
        assert!(parse_iso_date_to_days("2026-02-29").is_err());
        assert!(parse_iso_date_to_days("2026-13-01").is_err());
        assert!(parse_iso_date_to_days("2026-+1-+5").is_err());
    }

    #[test]
    fn handles_weekday_and_overflow_bounds_safely() {
        // 1970-01-01 was Thursday (Mon=0..Sun=6 -> 3)
        assert_eq!(days_to_weekday_mon0(0), 3);
        // 2026-12-14 is Monday (0)
        assert_eq!(
            days_to_weekday_mon0(parse_iso_date_to_days("2026-12-14").unwrap()),
            0
        );
        assert!(add_days_to_iso_date("2026-12-14", i64::MAX).is_err());
        assert!(days_to_iso_date(i64::MAX).is_err());
        assert!(days_to_iso_date(i64::MIN).is_err());
    }

    #[test]
    fn utc_iso_formatter_handles_epoch_and_leap_years() {
        assert_eq!(format_unix_millis_iso(0, 0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_unix_millis_iso(951_827_696, 789),
            "2000-02-29T12:34:56.789Z"
        );
        assert_eq!(
            format_unix_millis_iso(1_709_251_199, 5),
            "2024-02-29T23:59:59.005Z"
        );
    }
}
