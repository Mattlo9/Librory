use crate::error::AppError;
use crate::time;

pub const MIN_EASE_FACTOR: f64 = 1.3;
pub const MAX_EASE_FACTOR: f64 = 3.5;
pub const DEFAULT_EASE_FACTOR: f64 = 2.5;
pub const MAX_INTERVAL_DAYS: i64 = 3650;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CardState {
    New,
    Learning,
    Review,
    Relearning,
}

impl CardState {
    pub fn parse(raw: &str) -> Result<Self, AppError> {
        match raw {
            "new" => Ok(Self::New),
            "learning" => Ok(Self::Learning),
            "review" => Ok(Self::Review),
            "relearning" => Ok(Self::Relearning),
            _ => Err(AppError::validation("Estado de flashcard inválido.")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Learning => "learning",
            Self::Review => "review",
            Self::Relearning => "relearning",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SrsCardState {
    pub state: String,
    pub repetitions: i64,
    pub interval_days: i64,
    pub ease_factor: f64,
    pub lapses: i64,
    pub due_date: Option<String>,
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

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

pub fn clamp_ease(value: f64) -> f64 {
    if !value.is_finite() {
        return DEFAULT_EASE_FACTOR;
    }
    round2(value.clamp(MIN_EASE_FACTOR, MAX_EASE_FACTOR))
}

struct Fnv1a64(u64);

impl Fnv1a64 {
    const fn new() -> Self {
        Self(0xcbf2_9ce4_8422_2325)
    }

    fn write_bytes(&mut self, bytes: &[u8]) {
        let mut hash = self.0;
        for &byte in bytes {
            hash ^= byte as u64;
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        self.0 = hash;
    }

    fn write_i64(&mut self, value: i64) {
        let mut buf = [0u8; 20];
        let mut pos = buf.len();
        let neg = value < 0;
        let mut n = value.unsigned_abs();
        if n == 0 {
            pos -= 1;
            buf[pos] = b'0';
        } else {
            while n > 0 {
                pos -= 1;
                buf[pos] = b'0' + (n % 10) as u8;
                n /= 10;
            }
        }
        if neg {
            pos -= 1;
            buf[pos] = b'-';
        }
        self.write_bytes(&buf[pos..]);
    }

    fn finish(self) -> u64 {
        self.0
    }
}

fn hash_fuzz_seed(
    card_id: &str,
    reps: i64,
    lapses: i64,
    today_local_date: &str,
    rating: u8,
) -> u64 {
    let mut hasher = Fnv1a64::new();
    hasher.write_bytes(card_id.as_bytes());
    hasher.write_bytes(b":");
    hasher.write_i64(reps);
    hasher.write_bytes(b":");
    hasher.write_i64(lapses);
    hasher.write_bytes(b":");
    hasher.write_bytes(today_local_date.as_bytes());
    hasher.write_bytes(b":");
    hasher.write_bytes(&[b'0' + rating]);
    hasher.finish()
}

fn apply_deterministic_fuzz_hash(
    interval: i64,
    min_allowed: i64,
    max_allowed: i64,
    hash: u64,
) -> i64 {
    let bounded_max = max_allowed.min(MAX_INTERVAL_DAYS);
    let bounded_min = min_allowed.clamp(0, bounded_max);
    let clamped = interval.clamp(bounded_min, bounded_max);

    if !(7..MAX_INTERVAL_DAYS).contains(&clamped) || bounded_min >= bounded_max {
        return clamped;
    }

    let span = (((clamped as f64) * 0.05).round() as i64).clamp(1, 15);
    let range = (span * 2 + 1) as u64;
    let delta = (hash % range) as i64 - span;
    clamped
        .saturating_add(delta)
        .clamp(bounded_min, bounded_max)
}

fn fnv1a_64(seed: &str) -> u64 {
    let mut hasher = Fnv1a64::new();
    hasher.write_bytes(seed.as_bytes());
    hasher.finish()
}

fn apply_deterministic_fuzz(interval: i64, min_allowed: i64, max_allowed: i64, seed: &str) -> i64 {
    apply_deterministic_fuzz_hash(interval, min_allowed, max_allowed, fnv1a_64(seed))
}

/// Computes all 4 SM-2 outcomes (`[Again, Hard, Good, Easy]`) together so preview button labels
/// and persisted review transitions stay 100% identical while preserving monotonic ordering.
pub fn compute_sm2_outcomes(
    current: &SrsCardState,
    today_local_date: &str,
    card_id: &str,
) -> Result<[SrsScheduleOutcome; 4], AppError> {
    let today_days = time::parse_iso_date_to_days(today_local_date)?;
    let card_state = CardState::parse(&current.state)?;

    let ef = clamp_ease(current.ease_factor);
    let reps = current.repetitions.clamp(0, 100_000);
    let interval = current.interval_days.clamp(0, MAX_INTERVAL_DAYS);
    let lapses = current.lapses.clamp(0, 100_000);

    let overdue_days = if card_state == CardState::Review && reps > 0 {
        current
            .due_date
            .as_deref()
            .and_then(|d| time::parse_iso_date_to_days(d).ok())
            .map(|due| today_days.saturating_sub(due).clamp(0, MAX_INTERVAL_DAYS))
            .unwrap_or(0)
    } else {
        0
    };

    // 1. Again (rating = 1)
    let (again_state, again_ease, again_lapses) = match card_state {
        CardState::Review => (
            CardState::Relearning,
            clamp_ease(ef - 0.20),
            lapses.saturating_add(1),
        ),
        // Fix: repeated "Again" while in relearning must neither inflate lapses nor erode ease repeatedly.
        CardState::Relearning => (CardState::Relearning, ef, lapses),
        CardState::New | CardState::Learning => (CardState::Learning, ef, lapses),
    };
    let again_outcome = SrsScheduleOutcome {
        next_state: again_state.as_str().to_string(),
        next_repetitions: 0,
        next_interval_days: 0,
        next_ease_factor: again_ease,
        next_lapses: again_lapses,
        next_due_date: today_local_date.to_string(),
    };

    // 2. Hard (rating = 2)
    let (hard_state, hard_reps, hard_interval, hard_ease) = if reps == 0
        && card_state != CardState::Review
    {
        // Fix: Hard during relearning preserves `relearning` instead of demoting to `learning`.
        let (next_st, next_e) = if card_state == CardState::Relearning {
            (CardState::Relearning, ef)
        } else {
            (CardState::Learning, clamp_ease(ef - 0.15))
        };
        (next_st, 1, 1, next_e)
    } else {
        let eff_base = interval
            .max(1)
            .saturating_add(overdue_days / 4)
            .min(MAX_INTERVAL_DAYS);
        let min_hard = interval.max(1).saturating_add(1).min(MAX_INTERVAL_DAYS);
        let raw_hard = (((eff_base as f64) * 1.2).round() as i64)
            .max(min_hard)
            .min(MAX_INTERVAL_DAYS);
        let seed = format!("{card_id}:{reps}:{lapses}:{today_local_date}:2");
        let fuzzed_hard = apply_deterministic_fuzz(raw_hard, min_hard, MAX_INTERVAL_DAYS, &seed);
        (
            CardState::Review,
            reps.saturating_add(1),
            fuzzed_hard,
            clamp_ease(ef - 0.15),
        )
    };
    let hard_outcome = SrsScheduleOutcome {
        next_state: hard_state.as_str().to_string(),
        next_repetitions: hard_reps,
        next_interval_days: hard_interval,
        next_ease_factor: hard_ease,
        next_lapses: lapses,
        next_due_date: time::add_days_to_iso_date(today_local_date, hard_interval)?,
    };

    // 3. Good (rating = 3)
    let (good_reps, good_interval) = if reps == 0 && card_state != CardState::Review {
        (
            1,
            2.max(hard_interval.saturating_add(1))
                .min(MAX_INTERVAL_DAYS),
        )
    } else {
        let min_good = hard_interval.saturating_add(1).min(MAX_INTERVAL_DAYS);
        let eff_base = interval
            .max(1)
            .saturating_add(overdue_days / 2)
            .min(MAX_INTERVAL_DAYS);
        let raw = ((eff_base as f64) * ef).round() as i64;
        let target = if reps <= 1 { raw.max(6) } else { raw }
            .max(min_good)
            .min(MAX_INTERVAL_DAYS);
        let seed = format!("{card_id}:{reps}:{lapses}:{today_local_date}:3");
        let fuzzed = apply_deterministic_fuzz(target, min_good, MAX_INTERVAL_DAYS, &seed);
        (reps.saturating_add(1), fuzzed)
    };
    let good_outcome = SrsScheduleOutcome {
        next_state: CardState::Review.as_str().to_string(),
        next_repetitions: good_reps,
        next_interval_days: good_interval,
        next_ease_factor: ef,
        next_lapses: lapses,
        next_due_date: time::add_days_to_iso_date(today_local_date, good_interval)?,
    };

    // 4. Easy (rating = 4)
    let easy_ease = clamp_ease(ef + 0.15);
    let (easy_reps, easy_interval) = if reps == 0 && card_state != CardState::Review {
        (
            2,
            4.max(good_interval.saturating_add(1))
                .min(MAX_INTERVAL_DAYS),
        )
    } else if reps == 1 {
        let min_easy = good_interval.saturating_add(2).min(MAX_INTERVAL_DAYS);
        let raw = (((good_interval as f64) * 1.3).round() as i64)
            .max(min_easy)
            .min(MAX_INTERVAL_DAYS);
        let seed = format!("{card_id}:{reps}:{lapses}:{today_local_date}:4");
        let fuzzed = apply_deterministic_fuzz(raw, min_easy, MAX_INTERVAL_DAYS, &seed);
        (2, fuzzed)
    } else {
        let min_easy = good_interval.saturating_add(1).min(MAX_INTERVAL_DAYS);
        let eff_base = interval
            .max(1)
            .saturating_add(overdue_days)
            .min(MAX_INTERVAL_DAYS);
        let raw = (((eff_base as f64) * ef * 1.3).round() as i64)
            .max(min_easy)
            .min(MAX_INTERVAL_DAYS);
        let seed = format!("{card_id}:{reps}:{lapses}:{today_local_date}:4");
        let fuzzed = apply_deterministic_fuzz(raw, min_easy, MAX_INTERVAL_DAYS, &seed);
        (reps.saturating_add(1), fuzzed)
    };
    let easy_outcome = SrsScheduleOutcome {
        next_state: CardState::Review.as_str().to_string(),
        next_repetitions: easy_reps,
        next_interval_days: easy_interval,
        next_ease_factor: easy_ease,
        next_lapses: lapses,
        next_due_date: time::add_days_to_iso_date(today_local_date, easy_interval)?,
    };

    Ok([again_outcome, hard_outcome, good_outcome, easy_outcome])
}

/// Computes the next SM-2 scheduling state for a card given rating `1..=4`.
pub fn compute_sm2_review_for_card(
    current: &SrsCardState,
    rating: i64,
    today_local_date: &str,
    card_id: &str,
) -> Result<SrsScheduleOutcome, AppError> {
    if !(1..=4).contains(&rating) {
        return Err(AppError::validation(
            "Calificación de repaso inválida (debe ser entre 1 y 4).",
        ));
    }
    let outcomes = compute_sm2_outcomes(current, today_local_date, card_id)?;
    let idx = (rating - 1) as usize;
    Ok(outcomes[idx].clone())
}

/// Zero-allocation SM-2 interval preview `[Again, Hard, Good, Easy]` matching
/// `compute_sm2_outcomes` bit-for-bit using pre-parsed `today_days` and streaming FNV-1a.
#[allow(clippy::too_many_arguments)]
pub fn preview_rating_days_fast(
    state: &str,
    repetitions: i64,
    interval_days: i64,
    ease_factor: f64,
    lapses: i64,
    due_date: Option<&str>,
    today_local_date: &str,
    today_days: i64,
    card_id: &str,
) -> [i64; 4] {
    let Ok(card_state) = CardState::parse(state) else {
        return [0, 1, 2, 4];
    };

    let ef = clamp_ease(ease_factor);
    let reps = repetitions.clamp(0, 100_000);
    let interval = interval_days.clamp(0, MAX_INTERVAL_DAYS);
    let clamped_lapses = lapses.clamp(0, 100_000);

    let overdue_days = if card_state == CardState::Review && reps > 0 {
        due_date
            .and_then(|d| time::parse_iso_date_to_days(d).ok())
            .map(|due| today_days.saturating_sub(due).clamp(0, MAX_INTERVAL_DAYS))
            .unwrap_or(0)
    } else {
        0
    };

    // 1. Again (rating = 1)
    let again_interval = 0;

    // 2. Hard (rating = 2)
    let hard_interval = if reps == 0 && card_state != CardState::Review {
        1
    } else {
        let eff_base = interval
            .max(1)
            .saturating_add(overdue_days / 4)
            .min(MAX_INTERVAL_DAYS);
        let min_hard = interval.max(1).saturating_add(1).min(MAX_INTERVAL_DAYS);
        let raw_hard = (((eff_base as f64) * 1.2).round() as i64)
            .max(min_hard)
            .min(MAX_INTERVAL_DAYS);
        let hash = hash_fuzz_seed(card_id, reps, clamped_lapses, today_local_date, 2);
        apply_deterministic_fuzz_hash(raw_hard, min_hard, MAX_INTERVAL_DAYS, hash)
    };

    // 3. Good (rating = 3)
    let good_interval = if reps == 0 && card_state != CardState::Review {
        2.max(hard_interval.saturating_add(1))
            .min(MAX_INTERVAL_DAYS)
    } else {
        let min_good = hard_interval.saturating_add(1).min(MAX_INTERVAL_DAYS);
        let eff_base = interval
            .max(1)
            .saturating_add(overdue_days / 2)
            .min(MAX_INTERVAL_DAYS);
        let raw = ((eff_base as f64) * ef).round() as i64;
        let target = if reps <= 1 { raw.max(6) } else { raw }
            .max(min_good)
            .min(MAX_INTERVAL_DAYS);
        let hash = hash_fuzz_seed(card_id, reps, clamped_lapses, today_local_date, 3);
        apply_deterministic_fuzz_hash(target, min_good, MAX_INTERVAL_DAYS, hash)
    };

    // 4. Easy (rating = 4)
    let easy_interval = if reps == 0 && card_state != CardState::Review {
        4.max(good_interval.saturating_add(1))
            .min(MAX_INTERVAL_DAYS)
    } else if reps == 1 {
        let min_easy = good_interval.saturating_add(2).min(MAX_INTERVAL_DAYS);
        let raw = (((good_interval as f64) * 1.3).round() as i64)
            .max(min_easy)
            .min(MAX_INTERVAL_DAYS);
        let hash = hash_fuzz_seed(card_id, reps, clamped_lapses, today_local_date, 4);
        apply_deterministic_fuzz_hash(raw, min_easy, MAX_INTERVAL_DAYS, hash)
    } else {
        let min_easy = good_interval.saturating_add(1).min(MAX_INTERVAL_DAYS);
        let eff_base = interval
            .max(1)
            .saturating_add(overdue_days)
            .min(MAX_INTERVAL_DAYS);
        let raw = (((eff_base as f64) * ef * 1.3).round() as i64)
            .max(min_easy)
            .min(MAX_INTERVAL_DAYS);
        let hash = hash_fuzz_seed(card_id, reps, clamped_lapses, today_local_date, 4);
        apply_deterministic_fuzz_hash(raw, min_easy, MAX_INTERVAL_DAYS, hash)
    };

    [again_interval, hard_interval, good_interval, easy_interval]
}

/// Computes the 4 button interval previews `[Again, Hard, Good, Easy]` in days for UI rendering.
#[cfg(test)]
pub fn preview_rating_days(
    current: &SrsCardState,
    today_local_date: &str,
    card_id: &str,
) -> [i64; 4] {
    let Ok(today_days) = time::parse_iso_date_to_days(today_local_date) else {
        return [0, 1, 2, 4];
    };
    preview_rating_days_fast(
        &current.state,
        current.repetitions,
        current.interval_days,
        current.ease_factor,
        current.lapses,
        current.due_date.as_deref(),
        today_local_date,
        today_days,
        card_id,
    )
}

/// Computes the consecutive daily review streak given distinct local dates ordered descending (`YYYY-MM-DD`).
pub fn compute_review_streak(distinct_desc_dates: &[String], today_local_date: &str) -> i64 {
    let Ok(today_days) = time::parse_iso_date_to_days(today_local_date) else {
        return 0;
    };

    let mut expected_day: Option<i64> = None;
    let mut streak = 0i64;

    for date_str in distinct_desc_dates {
        let Ok(day) = time::parse_iso_date_to_days(date_str) else {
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
    use std::collections::HashSet;

    fn mk_card(
        state: &str,
        repetitions: i64,
        interval_days: i64,
        ease_factor: f64,
        lapses: i64,
        due_date: Option<&str>,
    ) -> SrsCardState {
        SrsCardState {
            state: state.to_string(),
            repetitions,
            interval_days,
            ease_factor,
            lapses,
            due_date: due_date.map(str::to_string),
        }
    }

    #[test]
    fn sm2_preserves_strict_rating_order_and_bounds() {
        let new_card = mk_card("new", 0, 0, 2.5, 0, None);
        let r1 = compute_sm2_review_for_card(&new_card, 1, "2026-12-12", "c1").unwrap();
        let r2 = compute_sm2_review_for_card(&new_card, 2, "2026-12-12", "c1").unwrap();
        let r3 = compute_sm2_review_for_card(&new_card, 3, "2026-12-12", "c1").unwrap();
        let r4 = compute_sm2_review_for_card(&new_card, 4, "2026-12-12", "c1").unwrap();

        assert!(r1.next_interval_days < r2.next_interval_days);
        assert!(r2.next_interval_days < r3.next_interval_days);
        assert!(r3.next_interval_days < r4.next_interval_days);
        assert_eq!(r1.next_lapses, 0);
        assert_eq!(r1.next_state, "learning");
        assert_eq!(r2.next_state, "learning");
        assert_eq!(r3.next_state, "review");
        assert_eq!(r4.next_state, "review");

        let review_card = mk_card("review", 3, 15, 1.3, 1, Some("2026-12-12"));
        let m1 = compute_sm2_review_for_card(&review_card, 1, "2026-12-12", "c2").unwrap();
        let m2 = compute_sm2_review_for_card(&review_card, 2, "2026-12-12", "c2").unwrap();
        let m3 = compute_sm2_review_for_card(&review_card, 3, "2026-12-12", "c2").unwrap();
        let m4 = compute_sm2_review_for_card(&review_card, 4, "2026-12-12", "c2").unwrap();

        assert!(m1.next_interval_days < m2.next_interval_days);
        assert!(m2.next_interval_days < m3.next_interval_days);
        assert!(m3.next_interval_days < m4.next_interval_days);
        assert_eq!(m1.next_lapses, 2);
        assert_eq!(m1.next_state, "relearning");
        assert_eq!(m1.next_ease_factor, MIN_EASE_FACTOR);
    }

    #[test]
    fn fixes_relearning_double_lapse_and_hard_demotion() {
        let relearning = mk_card("relearning", 0, 0, 2.3, 2, Some("2026-12-12"));

        let again = compute_sm2_review_for_card(&relearning, 1, "2026-12-12", "c3").unwrap();
        assert_eq!(again.next_state, "relearning");
        assert_eq!(
            again.next_lapses, 2,
            "Repeated Again must not inflate lapses"
        );
        assert_eq!(
            again.next_ease_factor, 2.3,
            "Repeated Again in relearning must not compound ease penalty"
        );

        let hard = compute_sm2_review_for_card(&relearning, 2, "2026-12-12", "c3").unwrap();
        assert_eq!(
            hard.next_state, "relearning",
            "Hard with reps==0 in relearning must preserve relearning state"
        );
        assert_eq!(hard.next_repetitions, 1);
        assert_eq!(hard.next_interval_days, 1);
        assert_eq!(hard.next_ease_factor, 2.3);
    }

    #[test]
    fn gives_overdue_credit_and_deterministic_fuzzing_matching_previews() {
        let on_time = mk_card("review", 3, 20, 2.5, 0, Some("2026-12-14"));
        let late = mk_card("review", 3, 20, 2.5, 0, Some("2026-11-14"));

        let on_good = compute_sm2_review_for_card(&on_time, 3, "2026-12-14", "card-same").unwrap();
        let late_good = compute_sm2_review_for_card(&late, 3, "2026-12-14", "card-same").unwrap();
        assert!(late_good.next_interval_days > on_good.next_interval_days);

        // Preview days must match committed outcome bit-for-bit across all 4 ratings
        let previews = preview_rating_days(&late, "2026-12-14", "card-same");
        for rating in 1..=4 {
            let outcome =
                compute_sm2_review_for_card(&late, rating, "2026-12-14", "card-same").unwrap();
            assert_eq!(outcome.next_interval_days, previews[(rating - 1) as usize]);
        }

        // Batch fuzzing distributes mature intervals instead of clumping on one exact day
        let mature = mk_card("review", 5, 100, 2.5, 0, Some("2026-12-14"));
        let mut distinct_intervals = HashSet::new();
        for idx in 0..32 {
            let cid = format!("batch-card-{idx}");
            let out = compute_sm2_review_for_card(&mature, 3, "2026-12-14", &cid).unwrap();
            distinct_intervals.insert(out.next_interval_days);
        }
        assert!(distinct_intervals.len() > 1);
    }

    #[test]
    fn handles_extreme_values_and_rejects_invalid_inputs() {
        let extreme = SrsCardState {
            state: "review".to_string(),
            repetitions: i64::MAX,
            interval_days: i64::MAX,
            ease_factor: f64::NAN,
            lapses: i64::MAX,
            due_date: Some("2026-12-14".to_string()),
        };
        let out = compute_sm2_review_for_card(&extreme, 4, "2026-12-14", "ext").unwrap();
        assert_eq!(out.next_interval_days, MAX_INTERVAL_DAYS);
        assert_eq!(out.next_ease_factor, 2.65);

        assert!(compute_sm2_review_for_card(&extreme, 0, "2026-12-14", "ext").is_err());
        assert!(compute_sm2_review_for_card(&extreme, 5, "2026-12-14", "ext").is_err());

        let bad_state = mk_card("corrupt", 0, 0, 2.5, 0, None);
        assert!(compute_sm2_review_for_card(&bad_state, 3, "2026-12-14", "x").is_err());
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

    #[test]
    fn preview_rating_days_fast_matches_compute_sm2_outcomes_exhaustively() {
        let today = "2026-12-26";
        let today_days = time::parse_iso_date_to_days(today).unwrap();
        let states = ["new", "learning", "review", "relearning"];
        let reps_list = [0i64, 1, 2, 5, 12, i64::MAX];
        let intervals = [0i64, 1, 6, 7, 15, 30, 180, 3649, 3650, i64::MAX];
        let eases = [1.3, 1.85, 2.5, 3.2, 3.5, f64::NAN];
        let lapses_list = [0i64, 1, 4, 25];
        let due_dates = [
            None,
            Some("2026-11-01"),
            Some("2026-12-26"),
            Some("2027-01-10"),
        ];
        let card_ids = [
            "",
            "c1",
            "batch-card-42",
            "550e8400-e29b-41d4-a716-446655440000",
        ];

        for &state in &states {
            for &reps in &reps_list {
                for &interval in &intervals {
                    for &ease in &eases {
                        for &lapses in &lapses_list {
                            for &due in &due_dates {
                                for &cid in &card_ids {
                                    let card = mk_card(state, reps, interval, ease, lapses, due);
                                    let expected = compute_sm2_outcomes(&card, today, cid)
                                        .unwrap()
                                        .map(|o| o.next_interval_days);
                                    let actual = preview_rating_days_fast(
                                        state, reps, interval, ease, lapses, due, today,
                                        today_days, cid,
                                    );
                                    assert_eq!(
                                        actual, expected,
                                        "mismatch for state={state} reps={reps} interval={interval} ease={ease:?} lapses={lapses} due={due:?} cid={cid}"
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
        assert_eq!(
            preview_rating_days_fast("invalid", 0, 0, 2.5, 0, None, today, today_days, "x"),
            [0, 1, 2, 4]
        );
    }
}
