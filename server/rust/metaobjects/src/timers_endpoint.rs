//! Framework-free answering code for `metaobjects::timers` (`GET /timers`): constant-time
//! `timers.read` key guard (secret read by env var name only, never stored in plain text or
//! logged), five validated filters, non-resetting queries, and compact text / JSON formatting.

use std::collections::HashSet;
use std::collections::hash_map::RandomState;
use std::fmt;
use std::hash::{BuildHasher, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use indexmap::IndexMap;
use serde_json::{Number, Value, json};

use crate::sha256::Sha256;
use crate::timers::{TimerRegistry, default_timers};

pub const TIMERS_ROUTE_PATH: &str = "/timers";
pub const TIMERS_READ_PERMISSION: &str = "timers.read";
pub const TIMERS_TEXT_CONTENT_TYPE: &str = "text/plain; charset=utf-8";
pub const TIMERS_JSON_CONTENT_TYPE: &str = "application/json; charset=utf-8";
pub const TIMERS_ENVELOPE_CONTENT_TYPE: &str =
    "application/vnd.metaobjects.timers+json; charset=utf-8";
pub const DEFAULT_TIMERS_TOP: usize = 50;

const TIMERS_ENVELOPE_MEDIA_TYPE: &str = "application/vnd.metaobjects.timers+json";

const MAX_SAFE_INT: u64 = 9_007_199_254_740_991;
const MAX_INT32: u64 = 2_147_483_647;
const KNOWN_FIELDS: [&str; 5] = [
    "includeZero",
    "slowerThanMs",
    "minCalls",
    "changedSince",
    "top",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownTimer {
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TimerRow {
    pub name: String,
    pub kind: String,
    pub calls: u64,
    pub failed: u64,
    pub total_ms: f64,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub max_ms: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedTimerQuestion {
    pub include_zero: bool,
    pub slower_than_ms: Option<f64>,
    pub min_calls: Option<u64>,
    pub changed_since_ms: Option<i64>,
    pub top: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TimersQueryError {
    pub error: &'static str,
    pub field: String,
    pub expected: Option<&'static str>,
}

impl TimersQueryError {
    pub fn to_json(&self) -> String {
        match self.expected {
            Some(exp) => {
                json!({ "error": self.error, "field": self.field, "expected": exp }).to_string()
            }
            None => json!({ "error": self.error, "field": self.field }).to_string(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct TimerQueryResult {
    pub rows: Vec<TimerRow>,
    pub shares: Vec<u64>,
    pub total_with_calls: usize,
    pub total_matching: usize,
    pub total_rows: usize,
    pub started_at: i64,
    pub copy_id: String,
    pub question: ParsedTimerQuestion,
}

#[derive(Default, Clone, Copy)]
pub struct TimersQueryOptions<'a> {
    pub registry: Option<&'a TimerRegistry>,
    pub known: &'a [KnownTimer],
    pub copy_id: Option<&'a str>,
    pub now_ms: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimersResponseFormat {
    Text,
    Json,
    Envelope,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TimersHttpOutcome {
    NotFound,
    BadRequest {
        body: String,
    },
    Ok {
        content_type: &'static str,
        body: String,
    },
}

/// Constant-time guard for `timers.read`. Reads the secret by env var name only, stores only a
/// per-instance salted SHA-256 digest, and never exposes or logs the key.
pub struct TimersGuard {
    enabled: bool,
    salt: [u8; 16],
    expected_digest: Option<[u8; 32]>,
}

impl fmt::Debug for TimersGuard {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TimersGuard")
            .field("enabled", &self.enabled)
            .finish()
    }
}

impl TimersGuard {
    fn from_secret(secret: Option<String>) -> Self {
        let salt = random_salt();
        match secret.filter(|s| !s.is_empty()) {
            Some(s) => Self {
                enabled: true,
                salt,
                expected_digest: Some(salted_sha256(&salt, &s)),
            },
            None => Self {
                enabled: false,
                salt,
                expected_digest: None,
            },
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    pub fn verify_key(&self, presented: Option<&str>) -> bool {
        let Some(expected) = self.expected_digest.as_ref() else {
            return false;
        };
        let candidate = presented.unwrap_or("");
        let actual = salted_sha256(&self.salt, candidate);
        let mut diff = 0u8;
        for (x, y) in expected.iter().zip(actual.iter()) {
            diff |= std::hint::black_box(*x ^ *y);
        }
        !candidate.is_empty() && std::hint::black_box(diff) == 0
    }

    pub fn verify_header(&self, authorization: Option<&str>) -> bool {
        let token = authorization.and_then(|a| {
            let rest = a
                .get(..6)
                .filter(|p| p.eq_ignore_ascii_case("bearer"))
                .map(|_| &a[6..])?;
            let tok = rest.trim_start_matches([' ', '\t']);
            (tok.len() != rest.len() && !tok.is_empty() && !tok.contains(['\r', '\n']))
                .then_some(tok)
        });
        self.verify_key(token)
    }

    pub fn verify_headers(&self, authorizations: &[&str]) -> bool {
        authorizations.len() == 1 && self.verify_header(Some(authorizations[0]))
    }
}

pub fn create_timers_guard(key_env: &str) -> TimersGuard {
    create_timers_guard_with(key_env, |k| std::env::var(k).ok())
}

pub fn create_timers_guard_with(
    key_env: &str,
    env: impl Fn(&str) -> Option<String>,
) -> TimersGuard {
    TimersGuard::from_secret((!key_env.trim().is_empty()).then(|| env(key_env)).flatten())
}

fn random_salt() -> [u8; 16] {
    static COUNTER: AtomicU64 = AtomicU64::new(1);
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut h = Sha256::new();
    h.update(&seq.to_le_bytes());
    h.update(
        &SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos())
            .to_le_bytes(),
    );
    for i in 0u64..2 {
        let mut s = RandomState::new().build_hasher();
        s.write_u64(seq.wrapping_add(i));
        h.update(&s.finish().to_le_bytes());
    }
    let mut out = [0u8; 16];
    out.copy_from_slice(&h.finish()[..16]);
    out
}

fn salted_sha256(salt: &[u8; 16], value: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(salt);
    h.update(value.as_bytes());
    h.finish()
}

fn bad(field: &str, expected: &'static str) -> TimersQueryError {
    TimersQueryError {
        error: "invalid_filter_value",
        field: field.into(),
        expected: Some(expected),
    }
}

/// Parse and validate `TimerQuestion` fields from a URL query string (with or without leading `?`).
pub fn parse_query(raw_query: &str, now_ms: i64) -> Result<ParsedTimerQuestion, TimersQueryError> {
    let (mut include_zero, mut slower_than_ms, mut min_calls, mut changed_since_ms) =
        (false, None, None, None);
    let mut top = DEFAULT_TIMERS_TOP;
    for (key, vals) in decode_query(raw_query) {
        if !KNOWN_FIELDS.contains(&key.as_str()) {
            return Err(TimersQueryError {
                error: "invalid_filter_field",
                field: key,
                expected: None,
            });
        }
        if vals.len() > 1 {
            return Err(bad(&key, "single value"));
        }
        let raw = vals[0].as_str();
        match key.as_str() {
            "includeZero" => {
                include_zero = match raw {
                    "true" => true,
                    "false" => false,
                    _ => return Err(bad(&key, "boolean (true or false)")),
                }
            }
            "slowerThanMs" => {
                let d = (!raw.bytes().any(|b| b.is_ascii_whitespace()))
                    .then(|| {
                        serde_json::from_str::<Number>(raw)
                            .ok()
                            .and_then(|n| n.as_f64())
                    })
                    .flatten()
                    .filter(|v| v.is_finite() && *v >= 0.0)
                    .ok_or_else(|| bad(&key, "non-negative number (milliseconds)"))?;
                slower_than_ms = Some(d);
            }
            "minCalls" => {
                let n = (!raw.is_empty() && raw.bytes().all(|b| b.is_ascii_digit()))
                    .then(|| raw.parse::<u64>().ok())
                    .flatten()
                    .filter(|n| *n <= MAX_SAFE_INT)
                    .ok_or_else(|| bad(&key, "non-negative integer"))?;
                min_calls = Some(n);
            }
            "changedSince" => {
                changed_since_ms = Some(
                    parse_changed_since(raw, now_ms)
                        .ok_or_else(|| bad(&key, "ISO-8601 timestamp or UTC time (HH:MM)"))?,
                );
            }
            "top" => {
                let b = raw.as_bytes();
                let n = (!b.is_empty()
                    && (b'1'..=b'9').contains(&b[0])
                    && b[1..].iter().all(u8::is_ascii_digit))
                .then(|| raw.parse::<u64>().ok())
                .flatten()
                .filter(|n| (1..=MAX_INT32).contains(n))
                .ok_or_else(|| bad(&key, "positive integer"))?;
                top = n as usize;
            }
            _ => unreachable!(),
        }
    }
    Ok(ParsedTimerQuestion {
        include_zero,
        slower_than_ms,
        min_calls,
        changed_since_ms,
        top,
    })
}

fn decode_query(raw: &str) -> IndexMap<String, Vec<String>> {
    let mut out: IndexMap<String, Vec<String>> = IndexMap::new();
    for part in raw
        .strip_prefix('?')
        .unwrap_or(raw)
        .split('&')
        .filter(|p| !p.is_empty())
    {
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        out.entry(percent_decode(k))
            .or_default()
            .push(percent_decode(v));
    }
    out
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        if b[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if b[i] == b'%'
            && i + 2 < b.len()
            && b[i + 1].is_ascii_hexdigit()
            && b[i + 2].is_ascii_hexdigit()
            && let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16)
        {
            out.push(v);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

fn digits(b: &[u8]) -> Option<u32> {
    (!b.is_empty() && b.iter().all(u8::is_ascii_digit))
        .then(|| std::str::from_utf8(b).ok()?.parse().ok())
        .flatten()
}

fn parse_changed_since(raw: &str, now_ms: i64) -> Option<i64> {
    let b = raw.as_bytes();
    if (b.len() == 5 || b.len() == 8) && b[2] == b':' && (b.len() == 5 || b[5] == b':') {
        let (hr, mi, sc) = (
            digits(&b[..2])?,
            digits(&b[3..5])?,
            if b.len() == 8 { digits(&b[6..8])? } else { 0 },
        );
        if hr > 23 || mi > 59 || sc > 59 {
            return None;
        }
        let (y, mo, d, _, _, _) = civil_from_epoch_ms(now_ms);
        let ms = days_from_civil(y, mo, d).checked_mul(86_400_000)?
            + i64::from(hr * 3600 + mi * 60 + sc) * 1000;
        return Some(if ms > now_ms { ms - 86_400_000 } else { ms });
    }
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (year, month, day) = (
        digits(&b[..4])? as i64,
        digits(&b[5..7])?,
        digits(&b[8..10])?,
    );
    let leap = u32::from((year % 4 == 0 && year % 100 != 0) || year % 400 == 0);
    let dim = [0, 31, 28 + leap, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if !(1..=12).contains(&month) || day < 1 || day > dim[month as usize] {
        return None;
    }
    let (mut i, mut hr, mut mi, mut sc, mut ms_part, mut off_ms) =
        (10, 0u32, 0u32, 0u32, 0i64, 0i64);
    if i < b.len() {
        if !matches!(b[i], b'T' | b't' | b' ') || i + 6 > b.len() || b[i + 3] != b':' {
            return None;
        }
        hr = digits(&b[i + 1..i + 3])?;
        mi = digits(&b[i + 4..i + 6])?;
        i += 6;
        if b.get(i) == Some(&b':') {
            sc = digits(b.get(i + 1..i + 3)?)?;
            i += 3;
            if b.get(i) == Some(&b'.') {
                i += 1;
                let start = i;
                while i < b.len() && b[i].is_ascii_digit() {
                    i += 1;
                }
                if !(1..=9).contains(&(i - start)) {
                    return None;
                }
                let mut frac = [b'0'; 3];
                let take = (i - start).min(3);
                frac[..take].copy_from_slice(&b[start..start + take]);
                ms_part = i64::from(digits(&frac)?);
            }
        }
        if hr > 23 || mi > 59 || sc > 59 {
            return None;
        }
        if let Some(&tz) = b.get(i) {
            if matches!(tz, b'Z' | b'z') {
                i += 1;
            } else if matches!(tz, b'+' | b'-') {
                let sign = if tz == b'-' { -1i64 } else { 1i64 };
                let oh = digits(b.get(i + 1..i + 3)?)?;
                i += 3 + usize::from(b.get(i + 3) == Some(&b':'));
                let om = digits(b.get(i..i + 2)?)?;
                i += 2;
                if oh > 23 || om > 59 {
                    return None;
                }
                off_ms = sign * i64::from(oh * 60 + om) * 60_000;
            } else {
                return None;
            }
        }
    }
    (i == b.len()).then(|| {
        days_from_civil(year, month, day) * 86_400_000
            + i64::from(hr * 3600 + mi * 60 + sc) * 1000
            + ms_part
            - off_ms
    })
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - i64::from(m <= 2);
    let era = y.div_euclid(400);
    let yoe = (y - era * 400) as u64;
    let m = u64::from(m);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + u64::from(d) - 1;
    era * 146_097 + (yoe * 365 + yoe / 4 - yoe / 100 + doy) as i64 - 719_468
}

fn civil_from_epoch_ms(ms: i64) -> (i64, u32, u32, u32, u32, u32) {
    let secs = ms.div_euclid(1000);
    let z = secs.div_euclid(86_400) + 719_468;
    let sod = secs.rem_euclid(86_400) as u32;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    (
        yoe as i64 + era * 400 + i64::from(m <= 2),
        m,
        d,
        sod / 3600,
        (sod % 3600) / 60,
        sod % 60,
    )
}

fn copy_id_of(reg: &TimerRegistry, override_id: Option<&str>) -> String {
    if let Some(id) = override_id.filter(|s| !s.is_empty()) {
        return id.to_string();
    }
    reg.copy_id(|| {
        let s = random_salt();
        format!("{:02x}{:02x}", s[0], s[1])
    })
    .to_string()
}

/// Query recorded timings according to `question`. Never resets or mutates registry counters.
pub fn query_timers(
    question: &ParsedTimerQuestion,
    opts: &TimersQueryOptions<'_>,
) -> TimerQueryResult {
    let reg = match opts.registry {
        Some(r) => r,
        None => default_timers(),
    };
    let snap = reg.snapshot();
    let (mut grand_total_ms, mut total_with_calls) = (0.0, 0usize);
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut all: Vec<(TimerRow, i64)> = Vec::with_capacity(snap.len() + opts.known.len());
    for r in snap {
        grand_total_ms += r.total_ms;
        total_with_calls += usize::from(r.calls > 0);
        seen.insert((r.name.clone(), r.kind.clone()));
        all.push((
            TimerRow {
                name: r.name,
                kind: r.kind,
                calls: r.calls,
                failed: r.failed,
                total_ms: r.total_ms,
                p50_ms: r.p50_ms,
                p95_ms: r.p95_ms,
                max_ms: r.max_ms,
            },
            r.last_changed_at,
        ));
    }
    for k in opts.known {
        if seen.insert((k.name.clone(), k.kind.clone())) {
            all.push((
                TimerRow {
                    name: k.name.clone(),
                    kind: k.kind.clone(),
                    calls: 0,
                    failed: 0,
                    total_ms: 0.0,
                    p50_ms: 0.0,
                    p95_ms: 0.0,
                    max_ms: 0.0,
                },
                0,
            ));
        }
    }
    let total_rows = all.len();
    let mut filtered: Vec<(TimerRow, i64)> = all
        .into_iter()
        .filter(|(r, at)| {
            (question.include_zero || r.calls > 0)
                && question.slower_than_ms.is_none_or(|t| r.p95_ms > t)
                && question.min_calls.is_none_or(|m| r.calls >= m)
                && question.changed_since_ms.is_none_or(|s| *at >= s)
        })
        .collect();
    filtered.sort_by(|(a, _), (b, _)| {
        b.total_ms
            .total_cmp(&a.total_ms)
            .then_with(|| b.calls.cmp(&a.calls))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.kind.cmp(&b.kind))
    });
    let total_matching = filtered.len();
    let (mut rows, mut shares) = (Vec::new(), Vec::new());
    for (r, _) in filtered.into_iter().take(question.top) {
        shares.push(if grand_total_ms > 0.0 {
            round_half_up((r.total_ms / grand_total_ms) * 100.0)
        } else {
            0
        });
        rows.push(r);
    }
    TimerQueryResult {
        rows,
        shares,
        total_with_calls,
        total_matching,
        total_rows,
        started_at: reg.started_at(),
        copy_id: copy_id_of(reg, opts.copy_id),
        question: question.clone(),
    }
}

/// Pick the response format from `Accept`: compact text (default), bare JSON array, or whole JSON envelope.
pub fn negotiate_timers_format(accept: Option<&str>) -> TimersResponseFormat {
    let Some(accept) = accept.map(str::trim).filter(|s| !s.is_empty()) else {
        return TimersResponseFormat::Text;
    };
    let (mut envelope_q, mut json_q, mut text_q) = (-1.0f64, -1.0f64, -1.0f64);
    for part in accept.split(',') {
        let mut pieces = part.trim().split(';');
        let media = pieces.next().unwrap_or("").trim().to_ascii_lowercase();
        let mut q = 1.0f64;
        for p in pieces.map(str::trim) {
            if p.get(..2)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("q="))
            {
                let raw = &p[2..];
                let b = raw.as_bytes();
                let ok = matches!(b.first(), Some(b'0' | b'1'))
                    && (b.len() == 1
                        || (b[1] == b'.' && b.len() > 2 && b[2..].iter().all(u8::is_ascii_digit)));
                if ok && let Ok(v) = raw.parse::<f64>() {
                    q = v;
                }
            }
        }
        if media == TIMERS_ENVELOPE_MEDIA_TYPE && q > envelope_q {
            envelope_q = q;
        } else if media == "application/json" && q > json_q {
            json_q = q;
        } else if media == "text/plain" && q > text_q {
            text_q = q;
        }
    }
    if envelope_q > 0.0 && envelope_q >= json_q && envelope_q >= text_q {
        TimersResponseFormat::Envelope
    } else if json_q > 0.0 && json_q >= text_q {
        TimersResponseFormat::Json
    } else {
        TimersResponseFormat::Text
    }
}

/// True when `Accept` explicitly prefers `application/json` over `text/plain`. Compact text is default.
pub fn wants_timers_json(accept: Option<&str>) -> bool {
    let Some(accept) = accept.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let (mut json_q, mut text_q) = (-1.0f64, -1.0f64);
    for part in accept.split(',') {
        let mut pieces = part.trim().split(';');
        let media = pieces.next().unwrap_or("").trim().to_ascii_lowercase();
        let mut q = 1.0f64;
        for p in pieces.map(str::trim) {
            if p.get(..2)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("q="))
            {
                let raw = &p[2..];
                let b = raw.as_bytes();
                let ok = matches!(b.first(), Some(b'0' | b'1'))
                    && (b.len() == 1
                        || (b[1] == b'.' && b.len() > 2 && b[2..].iter().all(u8::is_ascii_digit)));
                if ok && let Ok(v) = raw.parse::<f64>() {
                    q = v;
                }
            }
        }
        if media == "application/json" && q > json_q {
            json_q = q;
        } else if media == "text/plain" && q > text_q {
            text_q = q;
        }
    }
    json_q > 0.0 && json_q >= text_q
}

fn round_half_up(v: f64) -> u64 {
    (v + 0.5).floor().max(0.0) as u64
}

fn fmt_count(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

fn fmt_ms(ms: f64) -> String {
    if ms == 0.0 {
        return "0".into();
    }
    if ms < 1.0 {
        let c = round_half_up(ms * 100.0);
        if c == 0 {
            return "0".into();
        }
        if c.is_multiple_of(100) {
            return (c / 100).to_string();
        }
        let s = format!("{}.{:02}", c / 100, c % 100);
        return s.strip_suffix('0').unwrap_or(&s).to_string();
    }
    round_half_up(ms).to_string()
}

pub fn format_timers_text(res: &TimerQueryResult, now_ms: i64) -> String {
    let total_part = if res.question.include_zero {
        fmt_count(res.total_rows)
    } else {
        format!("{} with calls", fmt_count(res.total_with_calls))
    };
    let mut out = format!(
        "timers[{} of {total_part}]{{name,kind,calls,failed,p50ms,p95ms,share}}:\n",
        fmt_count(res.rows.len())
    );
    let cell = |s: &str| {
        if s.contains(['"', ',', '\r', '\n']) {
            serde_json::to_string(s).unwrap_or_else(|_| s.into())
        } else {
            s.into()
        }
    };
    for (r, share) in res.rows.iter().zip(&res.shares) {
        out.push_str(&format!(
            "  {},{},{},{},{},{},{}%\n",
            cell(&r.name),
            cell(&r.kind),
            r.calls,
            r.failed,
            fmt_ms(r.p50_ms),
            fmt_ms(r.p95_ms),
            share
        ));
    }
    let (sy, sm, sd, sh, smi, _) = civil_from_epoch_ms(res.started_at);
    let next_top = if res.question.top < DEFAULT_TIMERS_TOP {
        DEFAULT_TIMERS_TOP
    } else {
        res.question.top.saturating_mul(2)
    };
    let (_, _, _, hh, hmi, _) = civil_from_epoch_ms(res.started_at.max(now_ms - 5 * 60_000));
    out.push_str(&format!(
        "since: {sy:04}-{sm:02}-{sd:02} {sh:02}:{smi:02} (process start)   copy: {}\n",
        res.copy_id
    ));
    out.push_str(&format!(
        "more: top={next_top} \u{00b7} slowerThanMs=500 \u{00b7} changedSince={hh:02}:{hmi:02}\n"
    ));
    out
}

fn json_num(d: f64) -> Value {
    if d == 0.0 {
        Value::Number(Number::from(0))
    } else if d == d.trunc() && d.abs() < 1e15 {
        Value::Number(Number::from(d as i64))
    } else {
        Number::from_f64(d).map_or(Value::Null, Value::Number)
    }
}

pub fn format_timers_json(res: &TimerQueryResult) -> String {
    Value::Array(
        res.rows
            .iter()
            .map(|r| {
                json!({
                    "name": r.name, "kind": r.kind, "calls": r.calls, "failed": r.failed,
                    "totalMs": json_num(r.total_ms), "p50Ms": json_num(r.p50_ms),
                    "p95Ms": json_num(r.p95_ms), "maxMs": json_num(r.max_ms),
                })
            })
            .collect(),
    )
    .to_string()
}

/// Render `res` as `{ "startedAt", "copyId", "rows": [...] }` (`application/vnd.metaobjects.timers+json`).
pub fn format_timers_envelope(res: &TimerQueryResult) -> String {
    let (sy, sm, sd, sh, smi, ss) = civil_from_epoch_ms(res.started_at);
    let started_at = format!("{sy:04}-{sm:02}-{sd:02}T{sh:02}:{smi:02}:{ss:02}Z");
    let rows_json = format_timers_json(res);
    format!(
        "{{\"startedAt\":{},\"copyId\":{},\"rows\":{rows_json}}}",
        serde_json::to_string(&started_at).expect("string json"),
        serde_json::to_string(&res.copy_id).expect("string json"),
    )
}

/// Framework-neutral HTTP handler shared by axum and custom transports.
pub fn evaluate_timers_request(
    guard: &TimersGuard,
    authorizations: &[&str],
    raw_query: &str,
    accept: Option<&str>,
    opts: &TimersQueryOptions<'_>,
) -> TimersHttpOutcome {
    if !guard.verify_headers(authorizations) {
        return TimersHttpOutcome::NotFound;
    }
    let now_ms = opts.now_ms.unwrap_or_else(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis().min(i64::MAX as u128) as i64)
    });
    let parsed = match parse_query(raw_query, now_ms) {
        Ok(q) => q,
        Err(err) => {
            return TimersHttpOutcome::BadRequest {
                body: err.to_json(),
            };
        }
    };
    let result = query_timers(&parsed, opts);
    match negotiate_timers_format(accept) {
        TimersResponseFormat::Envelope => TimersHttpOutcome::Ok {
            content_type: TIMERS_ENVELOPE_CONTENT_TYPE,
            body: format_timers_envelope(&result),
        },
        TimersResponseFormat::Json => TimersHttpOutcome::Ok {
            content_type: TIMERS_JSON_CONTENT_TYPE,
            body: format_timers_json(&result),
        },
        TimersResponseFormat::Text => TimersHttpOutcome::Ok {
            content_type: TIMERS_TEXT_CONTENT_TYPE,
            body: format_timers_text(&result, now_ms),
        },
    }
}
