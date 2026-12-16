//! `app.job @schedule`, a five-field cron expression in UTC, read into the values each field
//! matches. The core rule `ERR_SCHEDULE_BREAKS_PROMISE` ([`crate::systems_rules`]) judges a
//! job's schedule with it. Mirrors `server/typescript/packages/metadata/src/core/systems/cron.ts`
//! and the C#, Java and Python readers.
//!
//! What cron implementations disagree on is refused, not guessed: a day field that starts with
//! `*` but is not `*` beside a restricted other day field (`0 0 */2 * 1`), a range that wraps
//! (`22-2`), and a step on a single value (`5/15`).
//!
//! Numbers are read as TypeScript's `Number()` reads them, as `f64`, so a field of any length
//! is a value (out of range when too big, `Infinity` past the largest float), never a panic or
//! an error past the reader; and a message writes a number as JavaScript writes it.

use std::collections::BTreeSet;

/// Each field's matching values, sorted; `None` for `*`, every value. A job runs when EITHER
/// day field matches if both are restricted. `weekday` counts 1 (Monday) to 7 (Sunday).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cron {
    pub minute: Option<Vec<u32>>,
    pub hour: Option<Vec<u32>>,
    pub day: Option<Vec<u32>>,
    pub month: Option<Vec<u32>>,
    pub weekday: Option<Vec<u32>>,
}

struct Field {
    name: &'static str,
    min: u32,
    max: u32,
    names: Option<&'static [&'static str]>,
}

const WEEKDAYS: &[&str] = &["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS: &[&str] = &[
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

const FIELDS: [Field; 5] = [
    Field {
        name: "minute",
        min: 0,
        max: 59,
        names: None,
    },
    Field {
        name: "hour",
        min: 0,
        max: 23,
        names: None,
    },
    Field {
        name: "day of month",
        min: 1,
        max: 31,
        names: None,
    },
    Field {
        name: "month",
        min: 1,
        max: 12,
        names: Some(MONTHS),
    },
    Field {
        name: "day of week",
        min: 0,
        max: 7,
        names: Some(WEEKDAYS),
    },
];

/// Why a field has no one meaning.
struct NotCron(String);

fn is_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// A digit string read as TypeScript's `Number()` reads it: an `f64` (`inf` when too big).
fn number(digits: &str) -> f64 {
    digits.parse::<f64>().unwrap_or(f64::INFINITY)
}

/// A non-negative whole `f64` written as JavaScript writes it: plain digits below 1e21 (the
/// shortest round-trip digits padded with zeros), exponent form (`1e+29`) from 1e21 up, and
/// `Infinity` past the largest float.
pub fn js_number(n: f64) -> String {
    if n.is_infinite() {
        return "Infinity".to_string();
    }
    // `{:e}` writes the shortest round-trip digits: `1.2345678901234567e19`, `5.9e1`, `0e0`.
    let sci = format!("{n:e}");
    let (mantissa, exp) = sci.split_once('e').unwrap_or((sci.as_str(), "0"));
    let exponent: i32 = exp.parse().unwrap_or(0);
    if exponent >= 21 {
        return format!("{mantissa}e+{exponent}");
    }
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let width = usize::try_from(exponent + 1).unwrap_or(1);
    format!("{digits:0<width$}")
}

fn value(text: &str, f: &Field) -> Result<f64, NotCron> {
    if let Some(names) = f.names {
        let lower = text.to_lowercase();
        if let Some(i) = names.iter().position(|n| *n == lower) {
            return Ok(f64::from(u32::try_from(i).unwrap_or(0) + f.min));
        }
    }
    if !is_digits(text) {
        return Err(NotCron(format!("\"{text}\" is not a {}", f.name)));
    }
    let n = number(text);
    if n < f64::from(f.min) || n > f64::from(f.max) {
        return Err(NotCron(format!(
            "{} {} is outside {} to {}",
            f.name,
            js_number(n),
            f.min,
            f.max
        )));
    }
    Ok(n)
}

/// One comma-separated part as `([^/-]+)(?:-([^/-]+))?(?:/([0-9]+))?`: `(from, to, step)`.
fn split_part(part: &str) -> Option<(&str, Option<&str>, Option<&str>)> {
    let (body, step) = match part.split_once('/') {
        Some((body, step)) => {
            if !is_digits(step) {
                return None;
            }
            (body, Some(step))
        }
        None => (part, None),
    };
    let (from, to) = match body.split_once('-') {
        Some((from, to)) => (from, Some(to)),
        None => (body, None),
    };
    if from.is_empty() || to.is_some_and(|t| t.is_empty() || t.contains('-')) {
        return None;
    }
    Some((from, to, step))
}

/// The values one field matches, sorted, Sunday as 7; `None` for `*`, every value.
fn matches(text: &str, f: &Field) -> Result<Option<Vec<u32>>, NotCron> {
    if text == "*" {
        return Ok(None);
    }
    let mut out: BTreeSet<u32> = BTreeSet::new();
    for part in text.split(',') {
        let Some((from, to, step)) = split_part(part) else {
            return Err(NotCron(format!("\"{part}\" is not a {}", f.name)));
        };
        let step_by = step.map_or(1.0, number);
        if step.is_some() && step_by == 0.0 {
            return Err(NotCron(format!("\"{part}\" steps by 0")));
        }
        if from == "*" && to.is_some() {
            return Err(NotCron(format!("\"{part}\" is not a {}", f.name)));
        }
        if let Some(step) = step
            && from != "*"
            && to.is_none()
        {
            return Err(NotCron(format!(
                "cron implementations read \"{part}\", a step on a single value, differently: write the range ({from}-{}/{step})",
                f.max
            )));
        }
        // Day of week counts to 7 so that a range may end on Sunday (5-7); `*` stops at Saturday.
        let last = if f.max == 7 { 6 } else { f.max };
        let lo = if from == "*" {
            f64::from(f.min)
        } else {
            value(from, f)?
        };
        let hi = if from == "*" {
            f64::from(last)
        } else {
            match to {
                None => lo,
                Some(to) => value(to, f)?,
            }
        };
        if hi < lo {
            return Err(NotCron(format!("\"{part}\" ends before it starts")));
        }
        let mut v = lo;
        while v <= hi {
            // In range by construction: `lo` and `hi` are whole values of the field.
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let iv = v as u32;
            out.insert(if f.max == 7 {
                if iv.is_multiple_of(7) { 7 } else { iv % 7 }
            } else {
                iv
            });
            v += step_by;
        }
    }
    Ok(Some(out.into_iter().collect()))
}

/// A cron expression's five fields, or why it has no one meaning.
pub fn read_cron(text: &str) -> Result<Cron, String> {
    let trimmed = text.trim();
    let fields: Vec<&str> = if trimmed.is_empty() {
        vec![""]
    } else {
        trimmed.split_whitespace().collect()
    };
    if fields.len() != FIELDS.len() {
        let plural = if fields.len() == 1 { "" } else { "s" };
        return Err(format!(
            "it has {} field{plural}, and a schedule is a five-field cron expression",
            fields.len()
        ));
    }
    let read = |i: usize| matches(fields[i], &FIELDS[i]).map_err(|NotCron(why)| why);
    let minute = read(0)?;
    let hour = read(1)?;
    let day = read(2)?;
    let month = read(3)?;
    let weekday = read(4)?;
    if day.is_some()
        && weekday.is_some()
        && (fields[2].starts_with('*') || fields[4].starts_with('*'))
    {
        return Err(format!(
            "cron implementations disagree on whether \"{}\" and \"{}\" must both match or either may: list the days instead of stepping over \"*\"",
            fields[2], fields[4]
        ));
    }
    Ok(Cron {
        minute,
        hour,
        day,
        month,
        weekday,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cron(
        minute: Option<&[u32]>,
        hour: Option<&[u32]>,
        day: Option<&[u32]>,
        month: Option<&[u32]>,
        weekday: Option<&[u32]>,
    ) -> Cron {
        let v = |x: Option<&[u32]>| x.map(<[u32]>::to_vec);
        Cron {
            minute: v(minute),
            hour: v(hour),
            day: v(day),
            month: v(month),
            weekday: v(weekday),
        }
    }

    #[test]
    fn reads_each_field() {
        assert_eq!(
            read_cron("15 9 * * *"),
            Ok(cron(Some(&[15]), Some(&[9]), None, None, None))
        );
        assert_eq!(
            read_cron("0 */6 1,15 jan-mar mon-fri"),
            Ok(cron(
                Some(&[0]),
                Some(&[0, 6, 12, 18]),
                Some(&[1, 15]),
                Some(&[1, 2, 3]),
                Some(&[1, 2, 3, 4, 5])
            ))
        );
    }

    #[test]
    fn sunday_is_seven_and_a_range_may_end_on_it() {
        assert_eq!(
            read_cron("0 0 * * 0"),
            Ok(cron(Some(&[0]), Some(&[0]), None, None, Some(&[7])))
        );
        assert_eq!(
            read_cron("0 0 * * 5-7"),
            Ok(cron(Some(&[0]), Some(&[0]), None, None, Some(&[5, 6, 7])))
        );
    }

    #[test]
    fn refuses_what_implementations_disagree_on() {
        assert_eq!(
            read_cron("0 0 */2 * 1").unwrap_err(),
            "cron implementations disagree on whether \"*/2\" and \"1\" must both match or either may: list the days instead of stepping over \"*\""
        );
        assert_eq!(
            read_cron("0 22-2 * * *").unwrap_err(),
            "\"22-2\" ends before it starts"
        );
        assert_eq!(
            read_cron("5/15 * * * *").unwrap_err(),
            "cron implementations read \"5/15\", a step on a single value, differently: write the range (5-59/15)"
        );
        assert_eq!(read_cron("*/0 * * * *").unwrap_err(), "\"*/0\" steps by 0");
        assert_eq!(
            read_cron("1,,2 * * * *").unwrap_err(),
            "\"\" is not a minute"
        );
        assert_eq!(read_cron("x * * * *").unwrap_err(), "\"x\" is not a minute");
    }

    #[test]
    fn the_field_count() {
        assert_eq!(
            read_cron("").unwrap_err(),
            "it has 1 field, and a schedule is a five-field cron expression"
        );
        assert_eq!(
            read_cron("0 0 * *").unwrap_err(),
            "it has 4 fields, and a schedule is a five-field cron expression"
        );
    }

    #[test]
    fn an_over_long_number_is_a_reason_not_a_panic() {
        assert_eq!(
            read_cron("0 2 99999999999999999999999999999 * *").unwrap_err(),
            "day of month 1e+29 is outside 1 to 31"
        );
        assert_eq!(
            read_cron("0 2 12345678901234567890 * *").unwrap_err(),
            "day of month 12345678901234567000 is outside 1 to 31"
        );
        assert_eq!(
            read_cron(&format!("0 2 {} * *", "9".repeat(400))).unwrap_err(),
            "day of month Infinity is outside 1 to 31"
        );
        assert_eq!(
            read_cron(&format!("*/{} * * * *", "9".repeat(400))),
            Ok(cron(Some(&[0]), None, None, None, None))
        );
    }

    #[test]
    fn writes_numbers_as_javascript_does() {
        assert_eq!(js_number(59.0), "59");
        assert_eq!(js_number(0.0), "0");
        assert_eq!(js_number(1e21), "1e+21");
        assert_eq!(js_number(1.5e29), "1.5e+29");
        assert_eq!(js_number(1e20), "100000000000000000000");
    }
}
