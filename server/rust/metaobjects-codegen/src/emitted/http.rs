//! The REST mechanics the `service-routes` generator's crates share (ADR-0067 layer 5): how a
//! request becomes a call on a generated service, and how what the service answered becomes a
//! response.
//!
//! The routes are written into each package's transport crate; this crate holds only what every
//! one of them shares, so each refusal has one spelling in every app: the list query's named 400s
//! ([`list_query`]), `invalid_json`, `invalid_id`, `unknown_fields`, a `validation` 400 listing
//! every issue, `constraint_violation`, `method_not_allowed`, and a 500 that names nothing
//! (`internal`). It holds no rules: those are the service's.

use axum::Json;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use meta_service::{ListOpts, Page, ServiceError};
use meta_store::{Filter, Op, StoreError};
use meta_support::validation::{self, Violation};
// The list query reads decimals, durations and formats through these.
use meta_support::wire;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use serde_path_to_error::Segment;

mod list_query;

pub use list_query::{FilterRule, Kind, ListQuery, ListSpec, Node, Refusal, Search, Sort, SortRule};

/// Default maximum rows for a CSV export (100,000, the same in every port).
pub const DEFAULT_EXPORT_MAX_ROWS: u64 = 100_000;

/// One column of a CSV export.
#[derive(Debug, Clone, Copy)]
pub struct CsvColumn {
    pub name: &'static str,
    /// True for string/enum/uri columns whose cells carry the formula-injection guard.
    pub guard: bool,
}

/// CSV export metadata for one entity's list route.
#[derive(Debug, Clone, Copy)]
pub struct CsvSpec {
    pub filename: &'static str,
    pub columns: &'static [CsvColumn],
}

const INJECTION_PREFIX: [u8; 6] = [b'=', b'+', b'-', b'@', b'\t', 13];

fn wire_cell_text(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Array(_) | Value::Object(_) => v.to_string(),
    }
}

fn csv_cell(text: &str, guard: bool) -> String {
    let mut s = if guard && text.as_bytes().first().is_some_and(|b| INJECTION_PREFIX.contains(b)) {
        format!("'{text}")
    } else {
        text.to_string()
    };
    if s.bytes().any(|b| matches!(b, b'"' | b',' | 13 | 10)) {
        s = format!("\"{}\"", s.replace('"', "\"\""));
    }
    s
}

fn push_crlf(out: &mut String) {
    out.push(char::from(13));
    out.push(char::from(10));
}

/// Render `rows` (JSON objects in wire form) as RFC 4180 CSV with CRLF after every record.
pub fn write_csv(columns: &[CsvColumn], rows: &[Value]) -> String {
    let mut out = String::new();
    for (i, c) in columns.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&csv_cell(c.name, false));
    }
    push_crlf(&mut out);
    for row in rows {
        for (i, c) in columns.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let val = row.get(c.name).unwrap_or(&Value::Null);
            let text = wire_cell_text(val);
            out.push_str(&csv_cell(&text, c.guard));
        }
        push_crlf(&mut out);
    }
    out
}

/// Who a request runs for, read from the request: the app's own authentication. The routes hand
/// the actor to the service untouched, which hands it to the policy, the bodies, the hooks and the
/// event hook. `()` is the source that finds no actor, which a policy may refuse.
pub trait ActorSource<A>: Send + Sync + 'static {
    fn actor(&self, headers: &HeaderMap) -> Option<A>;
}

impl<A> ActorSource<A> for () {
    fn actor(&self, _headers: &HeaderMap) -> Option<A> {
        None
    }
}

/// An [`ActorSource`] that is a function of the headers.
pub struct ActorFn<F>(pub F);

impl<A, F> ActorSource<A> for ActorFn<F>
where
    F: Fn(&HeaderMap) -> Option<A> + Send + Sync + 'static,
{
    fn actor(&self, headers: &HeaderMap) -> Option<A> {
        (self.0)(headers)
    }
}

/// What a body may carry, for one entity's create or update route.
pub struct BodySpec {
    /// Every field the entity declares: any other key is unknown.
    pub declared: &'static [&'static str],
    /// The keys a create keeps. A declared key the client may not set is dropped, never refused.
    pub create: &'static [&'static str],
    /// The keys a create must carry, not null.
    pub create_required: &'static [&'static str],
    /// The keys an update keeps.
    pub update: &'static [&'static str],
    /// The keys an update may omit but may not set to null.
    pub update_not_null: &'static [&'static str],
    /// `api.unknownFields: reject` (the default): a body with an undeclared key is refused.
    pub reject_unknown: bool,
}

/// A response with a JSON body.
pub fn reply(status: StatusCode, body: Value) -> Response {
    (status, Json(body)).into_response()
}

fn refuse(status: StatusCode, code: &str) -> Response {
    reply(status, json!({ "error": code }))
}

/// `405 method_not_allowed`: the write verbs of a read-only route.
pub async fn method_not_allowed() -> Response {
    refuse(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed")
}

/// `400 invalid_id`: an `{id}` the key cannot hold.
pub fn invalid_id() -> Response {
    refuse(StatusCode::BAD_REQUEST, "invalid_id")
}

/// The whole-number key `text` spells: an optional `-` and ASCII digits with no leading zero,
/// no exponent, hex, plus sign, whitespace or negative zero, and in the key type's range.
pub fn int_key<K: std::str::FromStr>(text: &str) -> Result<K, Response> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    let canonical = !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit())
        && (digits == "0" || !digits.starts_with('0'))
        && text != "-0";
    match canonical.then(|| text.parse::<K>().ok()).flatten() {
        Some(key) => Ok(key),
        None => Err(invalid_id()),
    }
}

/// A list query and its paging/export options, ready for a service's list call.
pub struct Listed {
    pub query: meta_store::Query,
    pub with_count: bool,
    pub opts: ListOpts,
    pub export_csv: bool,
}

static PAGE_ONLY: ListSpec = ListSpec { filters: &[], sorts: &[], fields: &[] };

/// Parse `limit` and `offset` from a query string through the shared list query parser.
pub fn page_bounds(raw: Option<&str>) -> Result<(Option<u64>, Option<u64>), Response> {
    let parsed = list_query::parse(raw.unwrap_or(""), &PAGE_ONLY)
        .map_err(|r| reply(StatusCode::BAD_REQUEST, r.body()))?;
    Ok((parsed.limit, parsed.offset))
}

/// Parse a list route's query string against `spec`: the store query, or the named 400.
pub fn list(raw: Option<&str>, spec: &ListSpec) -> Result<Listed, Response> {
    list_with_export(raw, spec, None)
}

/// Parse a list route's query string against `spec`, enabling `?format=csv` capped at `export_max_rows`.
pub fn list_with_export(
    raw: Option<&str>,
    spec: &ListSpec,
    export_max_rows: Option<u64>,
) -> Result<Listed, Response> {
    let parsed = list_query::parse_served(raw.unwrap_or(""), spec, export_max_rows.is_some())
        .map_err(|r| reply(StatusCode::BAD_REQUEST, r.body()))?;
    let mut export_csv = false;
    let mut cap = None;
    let format = parsed.format.as_deref().filter(|fmt| *fmt != "json");
    if let (Some(max_rows), Some(fmt)) = (export_max_rows, format) {
        if fmt != "csv" {
            return Err(reply(
                StatusCode::BAD_REQUEST,
                json!({ "error": "invalid_format", "expected": ["csv", "json"] }),
            ));
        }
        let wc = parsed.raw_with_count.as_deref().unwrap_or("");
        if wc.eq_ignore_ascii_case("true") || wc == "1" {
            return Err(reply(
                StatusCode::BAD_REQUEST,
                json!({
                    "error": "export_with_count",
                    "message": "withCount cannot be combined with format=csv: only JSON carries the { rows, total } envelope.",
                }),
            ));
        }
        let paging_param = if parsed.with_more {
            Some("withMore")
        } else if parsed.with_next {
            Some("withNext")
        } else if parsed.after.is_some() {
            Some("after")
        } else {
            None
        };
        if let Some(param) = paging_param {
            return Err(reply(
                StatusCode::BAD_REQUEST,
                json!({
                    "error": "export_with_paging",
                    "param": param,
                    "message": "An export answers the rows alone; page it with limit and offset, or read the list without format to use withMore, withNext or after.",
                }),
            ));
        }
        export_csv = true;
        cap = Some(max_rows);
    }
    let mut filters: Vec<Filter> = parsed.filter.map(filter).into_iter().collect();
    if let Some(search) = parsed.search {
        let fields = search.fields.iter().map(|f| f.to_string()).collect();
        filters.push(Filter::Search { term: search.term, fields });
    }
    let filter = match filters.len() {
        0 => None,
        1 => filters.pop(),
        _ => Some(Filter::And(filters)),
    };
    let sort = parsed
        .sorts
        .into_iter()
        .map(|s| meta_store::Sort { field: s.field, descending: s.descending })
        .collect();
    let query =
        meta_store::Query { filter, sort, limit: parsed.limit, offset: parsed.offset, after: None };
    let opts = ListOpts {
        with_count: parsed.with_count,
        with_more: parsed.with_more,
        with_next: parsed.with_next,
        after: parsed.after,
        export_max_rows: cap,
    };
    Ok(Listed { query, with_count: parsed.with_count, opts, export_csv })
}

fn filter(node: Node) -> Filter {
    match node {
        Node::And(all) => Filter::And(all.into_iter().map(filter).collect()),
        Node::Or(any) => Filter::Or(any.into_iter().map(filter).collect()),
        Node::Leaf { field, op, value } => {
            // The parser admits only the operators the store has.
            let op = Op::of(&op).unwrap_or(Op::Eq);
            Filter::Field { field, op, value }
        }
    }
}

/// What a route answers: its response, either way. A refusal found before the service is
/// called is the `Err`, so a route reads each part of its request with `?`.
pub type Reply = Result<Response, Response>;

/// A list page: the bare array, or `{ rows, total?, more?, next? }`, or CSV when `csv` is `Some`.
pub fn page<T: Serialize>(out: Result<Page<T>, ServiceError>, secret: &[&str]) -> Reply {
    page_with_export(out, secret, None)
}

/// Like [`page`], rendering RFC 4180 CSV when `csv` is `Some`.
pub fn page_with_export<T: Serialize>(
    out: Result<Page<T>, ServiceError>,
    secret: &[&str],
    csv: Option<&CsvSpec>,
) -> Reply {
    Ok(match out {
        Ok(Page { rows, total, more, next }) => {
            if let Some(spec) = csv {
                return Ok(match to_json(&rows, secret) {
                    Ok(Value::Array(items)) => {
                        let body = write_csv(spec.columns, &items);
                        let mut headers = HeaderMap::new();
                        headers.insert(
                            header::CONTENT_TYPE,
                            HeaderValue::from_static("text/csv; charset=utf-8"),
                        );
                        if let Ok(disp) = HeaderValue::from_str(&format!(
                            "attachment; filename=\"{}.csv\"",
                            spec.filename
                        )) {
                            headers.insert(header::CONTENT_DISPOSITION, disp);
                        }
                        (StatusCode::OK, headers, body).into_response()
                    }
                    _ => internal(UNWRITTEN),
                });
            }
            if total.is_none() && more.is_none() && next.is_none() {
                answer(StatusCode::OK, &rows, secret)
            } else {
                match to_json(&rows, secret) {
                    Ok(rows) => {
                        let mut env = Map::new();
                        env.insert("rows".to_string(), rows);
                        if let Some(t) = total {
                            env.insert("total".to_string(), Value::from(t));
                        }
                        if let Some(m) = more {
                            env.insert("more".to_string(), Value::from(m));
                        }
                        if let Some(n) = next {
                            env.insert("next".to_string(), n.map_or(Value::Null, Value::from));
                        }
                        reply(StatusCode::OK, Value::Object(env))
                    }
                    Err(_) => internal(UNWRITTEN),
                }
            }
        }
        Err(e) => error(e),
    })
}

/// What an operation answered: `200` with it, less the credentials `secret` names.
pub fn ok<T: Serialize>(out: Result<T, ServiceError>, secret: &[&str]) -> Reply {
    send(StatusCode::OK, out, secret)
}

/// What a create answered: `201` with the row, less the credentials `secret` names.
pub fn created<T: Serialize>(out: Result<T, ServiceError>, secret: &[&str]) -> Reply {
    send(StatusCode::CREATED, out, secret)
}

fn send<T: Serialize>(status: StatusCode, out: Result<T, ServiceError>, secret: &[&str]) -> Reply {
    Ok(match out {
        Ok(v) => answer(status, &v, secret),
        Err(e) => error(e),
    })
}

/// `204` on success, whatever the operation answered.
pub fn no_content<T>(out: Result<T, ServiceError>) -> Reply {
    Ok(match out {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => error(e),
    })
}

/// `value` as JSON, with no credential `secret` names on any row in it.
fn to_json<T: Serialize>(value: &T, secret: &[&str]) -> Result<Value, serde_json::Error> {
    let mut value = serde_json::to_value(value)?;
    if !secret.is_empty() {
        let strip = |row: &mut Value| {
            if let Value::Object(m) = row {
                for k in secret {
                    m.remove(*k);
                }
            }
        };
        match &mut value {
            Value::Array(rows) => rows.iter_mut().for_each(strip),
            row => strip(row),
        }
    }
    Ok(value)
}

const UNWRITTEN: &str = "an answer could not be written as JSON";

fn answer<T: Serialize>(status: StatusCode, value: &T, secret: &[&str]) -> Response {
    match to_json(value, secret) {
        Ok(body) => reply(status, body),
        Err(_) => internal(UNWRITTEN),
    }
}

fn internal(what: &str) -> Response {
    // The kind of failure and the names it concerns. A database's or a serializer's own text can
    // quote a row's values, so it is not written.
    eprintln!("meta_http: internal error: {what}");
    refuse(StatusCode::INTERNAL_SERVER_ERROR, "internal")
}

/// The response for a service error.
pub fn error(e: ServiceError) -> Response {
    let status = StatusCode::from_u16(e.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    match e {
        ServiceError::Validation(violations) => validation_failed(issues(&violations)),
        ServiceError::LimitTooLarge { max } => reply(
            status,
            json!({
                "error": "limit_too_large",
                "maxLimit": max,
                "message": format!(
                    "At most {max} rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit."
                ),
            }),
        ),
        ServiceError::ExportTooLarge { max } => {
            reply(status, json!({ "error": "export_too_large", "maxRows": max }))
        }
        ServiceError::BadMarker(v) => reply(status, list_query::broken_marker_refusal(&v).body()),
        ServiceError::NoIdentity(p) => reply(status, list_query::no_identity_refusal(p).body()),
        ServiceError::Refused { code, message } => {
            let mut body = json!({ "error": code });
            if let Some(m) = message {
                body["message"] = Value::from(m);
            }
            reply(status, body)
        }
        ServiceError::Store(StoreError::UnknownField { field, .. })
        | ServiceError::Store(StoreError::BadValue { field, .. }) => {
            let message = format!("'{field}' is not a value the store can hold");
            validation_failed(vec![issue("custom", json!([field]), &message)])
        }
        ServiceError::Store(StoreError::Database(db)) => match constraint(&db) {
            Some((kind, status)) => {
                reply(status, json!({ "error": "constraint_violation", "constraint": kind }))
            }
            None => internal(&failure(&db)),
        },
        ServiceError::Store(StoreError::Decode { field, .. }) => {
            internal(&format!("a stored value of `{field}` does not fit its field"))
        }
        ServiceError::Store(other) => internal(&other.to_string()),
        other if status.is_server_error() => internal(other.code()),
        other => refuse(status, other.code()),
    }
}

/// What went wrong in the database: its error code and the constraint and table it names, or the
/// kind of failure for an error that is not the database's own.
fn failure(e: &sqlx::Error) -> String {
    let kind = match e {
        sqlx::Error::Database(db) => {
            let mut out = String::from("the database refused the statement");
            let named = [
                ("code", db.code().map(|c| c.into_owned())),
                ("constraint", db.constraint().map(str::to_string)),
                ("table", db.table().map(str::to_string)),
            ];
            for (what, name) in named {
                if let Some(name) = name {
                    out.push_str(&format!(", {what} {name}"));
                }
            }
            return out;
        }
        sqlx::Error::Io(e) => return format!("the database connection failed: {}", e.kind()),
        sqlx::Error::ColumnDecode { index, .. } => {
            return format!("the stored value of column {index} could not be read");
        }
        sqlx::Error::ColumnNotFound(column) => return format!("no column {column}"),
        sqlx::Error::Configuration(_) => "the database settings are not valid",
        sqlx::Error::Tls(_) => "the database's TLS connection failed",
        sqlx::Error::PoolTimedOut => "no database connection became free in time",
        sqlx::Error::PoolClosed => "the database pool is closed",
        sqlx::Error::RowNotFound => "the statement returned no row",
        sqlx::Error::Encode(_) => "a value could not be written for the database",
        sqlx::Error::Decode(_) => "a stored value could not be read",
        sqlx::Error::Protocol(_) => "the database answered something unexpected",
        _ => "the database call failed",
    };
    kind.to_string()
}

/// The kind of constraint a database refused a write by, and its status: 409 for a conflict with
/// another row, 400 for the request's own value.
fn constraint(e: &sqlx::Error) -> Option<(&'static str, StatusCode)> {
    use sqlx::error::ErrorKind;
    let sqlx::Error::Database(db) = e else {
        return None;
    };
    Some(match db.kind() {
        ErrorKind::UniqueViolation => ("unique", StatusCode::CONFLICT),
        ErrorKind::ForeignKeyViolation => ("foreign_key", StatusCode::CONFLICT),
        ErrorKind::NotNullViolation => ("not_null", StatusCode::BAD_REQUEST),
        ErrorKind::CheckViolation => ("check", StatusCode::BAD_REQUEST),
        // sqlx returns ErrorKind::Other for PostgreSQL 23001 (restrict_violation) and SQLite 1811
        // (SQLITE_CONSTRAINT_TRIGGER, which SQLite also uses for ON DELETE/UPDATE RESTRICT).
        // User-defined SQLite triggers also report 1811 with arbitrary text, so 1811 classifies
        // as foreign_key only when the database's own message is the exact fixed string.
        _ => match db.code().as_deref() {
            Some("23001") => ("foreign_key", StatusCode::CONFLICT),
            Some("1811") if db.message() == "FOREIGN KEY constraint failed" => {
                ("foreign_key", StatusCode::CONFLICT)
            }
            _ => return None,
        },
    })
}

/// `400 validation`, listing every issue.
fn validation_failed(issues: Vec<Value>) -> Response {
    reply(StatusCode::BAD_REQUEST, json!({ "error": "validation", "issues": issues }))
}

/// One issue: its code (Zod's name for the failure), the member's path and a sentence.
fn issue(code: &str, path: Value, message: &str) -> Value {
    json!({ "code": code, "path": path, "message": message })
}

/// A violation's `outer[0].inner` as `["outer", 0, "inner"]`, and `["a.b"]` as `["a.b"]`.
fn path(field: &str) -> Value {
    let mut out = Vec::new();
    let mut rest = field;
    while !rest.is_empty() {
        if let Some(quoted) = rest.strip_prefix("[\"") {
            let mut name = String::new();
            let mut chars = quoted.chars();
            while let Some(c) = chars.next() {
                match c {
                    '"' => break,
                    '\\' => name.extend(chars.next()),
                    c => name.push(c),
                }
            }
            out.push(Value::from(name));
            rest = chars.as_str().strip_prefix(']').unwrap_or_default();
        } else if let Some(item) = rest.strip_prefix('[') {
            let (at, after) = item.split_once(']').unwrap_or((item, ""));
            out.push(at.parse::<u64>().map_or_else(|_| Value::from(at), Value::from));
            rest = after;
        } else {
            let end = rest.find(['.', '[']).unwrap_or(rest.len());
            out.push(Value::from(&rest[..end]));
            rest = &rest[end..];
        }
        rest = rest.strip_prefix('.').unwrap_or(rest);
    }
    Value::Array(out)
}

/// The issues of the model's rules a value breaks, each by Zod's name for it.
pub fn issues(violations: &[Violation]) -> Vec<Value> {
    violations
        .iter()
        .map(|v| {
            let code = match v.rule {
                validation::RULE_LENGTH | validation::RULE_ARRAY | validation::RULE_NUMERIC => {
                    // The checks say which bound was broken: "at least" is the lower one.
                    if v.message.contains("at least") {
                        "too_small"
                    } else {
                        "too_big"
                    }
                }
                validation::RULE_REGEX | validation::RULE_FORMAT => "invalid_format",
                _ => "custom",
            };
            issue(code, path(&v.field), &v.message)
        })
        .collect()
}

/// A request body as JSON, or `400 invalid_json`.
fn json_body(bytes: &[u8]) -> Result<Value, Response> {
    serde_json::from_slice(bytes).map_err(|_| refuse(StatusCode::BAD_REQUEST, "invalid_json"))
}

/// The members of a body the route keeps: `400 invalid_json`, a `validation` 400 for a body that
/// is not an object, `400 unknown_fields` (sorted) for an undeclared key under `reject`; then
/// only the `keep` keys.
fn members(bytes: &[u8], spec: &BodySpec, keep: &[&str]) -> Result<Map<String, Value>, Response> {
    let Value::Object(mut body) = json_body(bytes)? else {
        let message = "the body must be a JSON object";
        return Err(validation_failed(vec![json!({
            "code": "invalid_type",
            "path": [],
            "message": message,
        })]));
    };
    if spec.reject_unknown {
        let mut unknown: Vec<&str> =
            body.keys().map(String::as_str).filter(|k| !spec.declared.contains(k)).collect();
        if !unknown.is_empty() {
            unknown.sort_unstable();
            let fields = json!({ "error": "unknown_fields", "fields": unknown });
            return Err(reply(StatusCode::BAD_REQUEST, fields));
        }
    }
    body.retain(|k, _| keep.contains(&k.as_str()));
    Ok(body)
}

fn bind<T: DeserializeOwned>(body: Map<String, Value>) -> Result<T, Vec<Value>> {
    serde_path_to_error::deserialize(Value::Object(body)).map_err(|e| {
        let mut path: Vec<Value> = e
            .path()
            .iter()
            .filter_map(|step| match step {
                Segment::Map { key } => Some(Value::from(key.as_str())),
                Segment::Seq { index } => Some(Value::from(*index)),
                Segment::Enum { .. } | Segment::Unknown => None,
            })
            .collect();
        let message = e.inner().to_string();
        let code = if message.starts_with("unknown variant") {
            "invalid_value"
        } else if message.starts_with("missing field") || message.starts_with("invalid type") {
            "invalid_type"
        } else {
            "custom"
        };
        // The path of an absent member is that of the object that lacks it.
        if let Some((name, _)) =
            message.strip_prefix("missing field `").and_then(|rest| rest.rsplit_once('`'))
        {
            path.push(Value::from(name));
        }
        vec![issue(code, Value::Array(path), &message)]
    })
}

fn missing(field: &str) -> Value {
    issue("invalid_type", json!([field]), &format!("'{field}' is required"))
}

/// A create body as `C`. A required key that is absent or null is an issue, listed together with
/// every rule a present member breaks (checked through the update body `P` and `check`, since a
/// body missing a required member is no `C` to check).
pub fn create_body<C, P>(
    bytes: &[u8],
    spec: &BodySpec,
    check: impl Fn(&P) -> Vec<Violation>,
) -> Result<C, Response>
where
    C: DeserializeOwned,
    P: DeserializeOwned,
{
    let body = members(bytes, spec, spec.create)?;
    let absent: Vec<&str> = spec
        .create_required
        .iter()
        .copied()
        .filter(|k| body.get(*k).is_none_or(Value::is_null))
        .collect();
    if absent.is_empty() {
        return bind(body).map_err(validation_failed);
    }
    let mut found: Vec<Value> = absent.iter().map(|k| missing(k)).collect();
    let mut present = body;
    present.retain(|k, v| !v.is_null() && spec.update.contains(&k.as_str()));
    if let Ok(partial) = bind::<P>(present) {
        found.extend(issues(&check(&partial)));
    }
    Err(validation_failed(found))
}

/// An update body as `P`. A null on a member that may not be null is an issue, listed together
/// with every rule a present member breaks.
pub fn update_body<P>(
    bytes: &[u8],
    spec: &BodySpec,
    check: impl Fn(&P) -> Vec<Violation>,
) -> Result<P, Response>
where
    P: DeserializeOwned,
{
    let mut body = members(bytes, spec, spec.update)?;
    let nulls: Vec<String> = body
        .iter()
        .filter(|(k, v)| v.is_null() && spec.update_not_null.contains(&k.as_str()))
        .map(|(k, _)| k.clone())
        .collect();
    if nulls.is_empty() {
        return bind(body).map_err(validation_failed);
    }
    let mut found: Vec<Value> = nulls.iter().map(|k| missing(k)).collect();
    body.retain(|k, _| !nulls.contains(k));
    if let Ok(partial) = bind::<P>(body) {
        found.extend(issues(&check(&partial)));
    }
    Err(validation_failed(found))
}

/// An operation's input as `I`, from a JSON body (an empty one is `{}`).
pub fn input_body<I: DeserializeOwned>(bytes: &[u8]) -> Result<I, Response> {
    let value = if bytes.iter().all(u8::is_ascii_whitespace) {
        Value::Object(Map::new())
    } else {
        json_body(bytes)?
    };
    let Value::Object(body) = value else {
        return Err(validation_failed(vec![issue(
            "invalid_type",
            json!([]),
            "the body must be an object",
        )]));
    };
    bind(body).map_err(validation_failed)
}
