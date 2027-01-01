//! Conditional emitted-crate transforms for opt-in call timers (`"timers": { "generate": true }`).
//! Uncalled when off, keeping `meta_store`, `meta_service` and `meta_http` byte-identical.

use crate::generator::EmittedFile;
use crate::names::literal;
use crate::writer::{CodeWriter, toml_string};

fn snippet(w: CodeWriter) -> String {
    let mut out = w.finish().expect("balanced");
    if out.ends_with('\n') {
        out.pop();
    }
    out
}

fn append_writer(src: &str, w: CodeWriter) -> String {
    let mut out = src.to_string();
    out.push(char::from(10));
    out.push_str(&w.finish().expect("balanced"));
    out
}

/// Patch a generated shared crate (`meta_store`, `meta_service`, `meta_http`) to depend on
/// `metaobjects` (if not already present) and transform its `src/lib.rs`.
pub fn apply_timers_crate(
    files: &mut [EmittedFile],
    crate_name: &str,
    transform: fn(&str) -> String,
) {
    let lib = format!("{crate_name}/src/lib.rs");
    let manifest = format!("{crate_name}/Cargo.toml");
    for f in files {
        if f.path == lib {
            f.content = transform(&f.content);
        } else if f.path == manifest && !f.content.contains("metaobjects = ") {
            let mut w = CodeWriter::new();
            w.line(format!(
                "metaobjects = {}",
                toml_string(metaobjects::REQUIREMENT)
            ));
            w.line("serde = \"1\"");
            let out = f.content.replacen("serde = \"1\"", &snippet(w), 1);
            assert_ne!(out, f.content, "serde dependency anchor not found");
            f.content = out;
        }
    }
}

const STORE_OPS: &[(&str, &str, &str)] = &[
    ("get", "table.model_name", "get"),
    ("get_for_update", "table.model_name", "get"),
    ("related", "target.model_name", "related"),
    ("related_from", "target.model_name", "related"),
    ("related_composite", "target.model_name", "related"),
    ("list", "table.model_name", "list"),
    ("count", "table.model_name", "count"),
    ("create", "table.model_name", "create"),
    ("update", "table.model_name", "update"),
    ("delete", "table.model_name", "delete"),
    ("transition", "table.model_name", "transition"),
];

fn wrap_store_fn(src: &str, name: &str, model_expr: &str, kind: &str) -> String {
    let prefix = format!("pub async fn {name}<");
    let start = src
        .find(&prefix)
        .unwrap_or_else(|| panic!("timers anchor not found: store.{name}"));
    let open = src[start..].find(" {").expect("fn open brace") + start;
    let sig = &src[start..open];
    let (p_start, p_end) = (sig.find('(').expect("(") + 1, sig.rfind(')').expect(")"));
    let args: Vec<&str> = sig[p_start..p_end]
        .lines()
        .filter_map(|l| l.trim().split(':').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let inner_sig = sig.replacen(&prefix, &format!("async fn {name}_inner<"), 1);
    let mut w = CodeWriter::new();
    let (head, last) = sig
        .rsplit_once('\n')
        .map_or((None, sig), |(h, l)| (Some(h), l));
    if let Some(h) = head {
        w.text(h);
    }
    w.block(format!("{last} {{"), |w| {
        w.line(format!("let fut = {name}_inner({});", args.join(", ")));
        w.line(format!("timed({model_expr}, {}, fut).await", literal(kind)));
    });
    w.blank();
    w.text(&format!("{inner_sig} {{"));
    let rep = snippet(w);
    let mut out = String::with_capacity(src.len() + rep.len());
    out.push_str(&src[..start]);
    out.push_str(&rep);
    out.push_str(&src[open + 2..]);
    out
}

/// Add `model_name` on `Table`, `is_constraint`, and call-timer wrappers to `meta_store/src/lib.rs`.
pub fn store_rs_timed(src: &str) -> String {
    let mut w_table = CodeWriter::new();
    w_table.text(
        r#"pub struct Table {
    /// The object's name in the model, for messages.
    pub object: &'static str,
    /// The object's full model name (`package::Entity`), for call timers.
    pub model_name: &'static str,"#,
    );
    let mut out = src.replacen(
        "pub struct Table {\n    /// The object's name in the model, for messages.\n    pub object: &'static str,",
        &snippet(w_table),
        1,
    );
    assert_ne!(out, src, "Table.object anchor not found");
    for &(name, model_expr, kind) in STORE_OPS {
        out = wrap_store_fn(&out, name, model_expr, kind);
    }
    let mut w = CodeWriter::new();
    w.text(
        r#"/// Whether a database error is a client-side constraint violation (status < 500), matching
/// `meta_http::constraint`: exact driver codes only, never a substring search over message text.
pub fn is_constraint(e: &sqlx::Error) -> bool {
    use sqlx::error::ErrorKind;
    let sqlx::Error::Database(db) = e else {
        return false;
    };
    matches!(
        db.kind(),
        ErrorKind::UniqueViolation
            | ErrorKind::ForeignKeyViolation
            | ErrorKind::NotNullViolation
            | ErrorKind::CheckViolation
    ) || matches!(db.code().as_deref(), Some("23001"))
        || (db.code().as_deref() == Some("1811") && db.message() == "FOREIGN KEY constraint failed")
}

fn is_store_failure<T>(res: &Result<T, StoreError>) -> bool {
    match res {
        Ok(_) => false,
        Err(StoreError::UnknownField { .. } | StoreError::BadValue { .. }) => false,
        Err(StoreError::Database(db)) => !is_constraint(db),
        Err(_) => true,
    }
}

async fn timed<T, F>(name: &'static str, kind: &'static str, fut: F) -> Result<T, StoreError>
where
    F: Future<Output = Result<T, StoreError>>,
{
    metaobjects::timers::time_layer(name, kind, fut, is_store_failure).await
}"#,
    );
    append_writer(&out, w)
}

/// Append the shared call-timer wrapper to `meta_service/src/lib.rs`.
pub fn service_rs_timed(src: &str) -> String {
    let mut w = CodeWriter::new();
    w.text(
        r#"fn is_service_failure<T>(res: &Result<T, ServiceError>) -> bool {
    match res {
        Ok(_) => false,
        Err(ServiceError::Store(StoreError::Database(db))) => !meta_store::is_constraint(db),
        Err(e) => e.status() >= 500,
    }
}

/// Time one generated service operation at the outermost layer.
pub async fn timed<T, F>(name: &'static str, kind: &'static str, fut: F) -> Result<T, ServiceError>
where
    F: Future<Output = Result<T, ServiceError>>,
{
    metaobjects::timers::time_layer(name, kind, fut, is_service_failure).await
}"#,
    );
    append_writer(src, w)
}

/// Append the shared call-timer wrapper to `meta_http/src/lib.rs`.
pub fn http_rs_timed(src: &str) -> String {
    let mut w = CodeWriter::new();
    w.text(
        r#"fn is_reply_failure(reply: &Reply) -> bool {
    match reply {
        Ok(res) | Err(res) => res.status().is_server_error(),
    }
}

/// Time one generated HTTP route handler at the outermost layer.
pub async fn timed<F>(name: &'static str, kind: &'static str, fut: F) -> Reply
where
    F: std::future::Future<Output = Reply>,
{
    metaobjects::timers::time_layer(name, kind, fut, is_reply_failure).await
}"#,
    );
    append_writer(src, w)
}

/// Append the axum `GET /timers` read-endpoint mount (`timers_router` / `timers_router_with`)
/// to `meta_http/src/lib.rs`.
pub fn http_rs_timers_endpoint(src: &str) -> String {
    let mut w = CodeWriter::new();
    w.text(
        r#"/// Mount `GET {prefix}/timers` for `metaobjects::timers`, reading the bearer key from `key_env`.
/// Unset/empty returns an empty router; missing/wrong keys and non-GET answer empty 404.
pub fn timers_router(key_env: &str, prefix: &str) -> axum::Router {
    let guard = metaobjects::timers_endpoint::create_timers_guard(key_env);
    timers_router_with(guard, prefix, None, Vec::new(), None, None)
}

/// Mount `GET {prefix}/timers` with an explicit guard, registry, known rows, copy id and clock.
pub fn timers_router_with(
    guard: metaobjects::timers_endpoint::TimersGuard,
    prefix: &str,
    registry: Option<std::sync::Arc<metaobjects::timers::TimerRegistry>>,
    known: Vec<metaobjects::timers_endpoint::KnownTimer>,
    copy_id: Option<String>,
    now: Option<std::sync::Arc<dyn Fn() -> i64 + Send + Sync>>,
) -> axum::Router {
    use axum::http::{HeaderValue, Method, StatusCode, Uri, header};
    use axum::response::IntoResponse;
    use metaobjects::timers_endpoint::{
        TIMERS_JSON_CONTENT_TYPE, TIMERS_ROUTE_PATH, TimersHttpOutcome, TimersQueryOptions,
        evaluate_timers_request,
    };
    if !guard.enabled() {
        return axum::Router::new();
    }
    let state = std::sync::Arc::new((guard, registry, known, copy_id, now));
    let path = format!("{}{}", prefix.trim_end_matches('/'), TIMERS_ROUTE_PATH);
    axum::Router::new().route(
        &path,
        axum::routing::any(move |method: Method, uri: Uri, headers: HeaderMap| {
            let state = state.clone();
            async move {
                if method != Method::GET {
                    return StatusCode::NOT_FOUND.into_response();
                }
                let auths: Vec<&str> = headers
                    .get_all(header::AUTHORIZATION)
                    .iter()
                    .map(|v| v.to_str().unwrap_or(""))
                    .collect();
                let accept_joined = headers
                    .get_all(header::ACCEPT)
                    .iter()
                    .filter_map(|v| v.to_str().ok())
                    .collect::<Vec<_>>()
                    .join(", ");
                let accept = (!accept_joined.is_empty()).then_some(accept_joined.as_str());
                let (guard, registry, known, copy_id, now) = &*state;
                let opts = TimersQueryOptions {
                    registry: registry.as_deref(),
                    known,
                    copy_id: copy_id.as_deref(),
                    now_ms: now.as_ref().map(|f| f()),
                };
                let query = uri.query().unwrap_or("");
                let (status, ct, body) =
                    match evaluate_timers_request(guard, &auths, query, accept, &opts) {
                        TimersHttpOutcome::NotFound => {
                            return StatusCode::NOT_FOUND.into_response();
                        }
                        TimersHttpOutcome::BadRequest { body } => {
                            (StatusCode::BAD_REQUEST, TIMERS_JSON_CONTENT_TYPE, body)
                        }
                        TimersHttpOutcome::Ok { content_type, body } => {
                            (StatusCode::OK, content_type, body)
                        }
                    };
                let hdrs = [
                    (header::CONTENT_TYPE, HeaderValue::from_static(ct)),
                    (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
                ];
                (status, hdrs, body).into_response()
            }
        }),
    )
}"#,
    );
    append_writer(src, w)
}
