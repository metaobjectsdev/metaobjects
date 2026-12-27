//! The `security-tests` generator: emits a runnable HTTP security test crate (`meta_security_tests`)
//! over your generated axum router (ADR-0066 Amendment 1).
//!
//! Proves over HTTP via `tower::ServiceExt::oneshot` (zero MetaObjects runtime dependencies):
//!   1. Every guarded route answers `401` when no actor is supplied.
//!   2. Every guarded route answers `403` when the actor holds no permissions.
//!   3. Every guarded route accepts an actor holding its exact permission (status not 401/403).
//!   4. Every paginated list route refuses `limit = maxLimit + 1` with `400 {"error":"limit_too_large"}`.
//!
//! Note: axum's `Router` does not expose a route table at runtime, so Rust emits no
//! `route_inventory` test case (see `docs/ports/rust.md` and `fixtures/security-tests-conformance/`).

use std::collections::BTreeMap;

use metaobjects_codegen::generator::{
    ERR_UNKNOWN_OPTION, EmittedFile, GenContext, GenError, Generator, Options, unknown_options,
};
use metaobjects_codegen::layers::security_tests::{
    CRUD_VERBS, SecurityTestPlan, SecurityTestPlanOptions, SecurityTestRoute, SecurityTestSurface,
    security_test_plan_for_ctx,
};
use metaobjects_codegen::names::{literal, snake};
use metaobjects_codegen::plan::SECURITY_TESTS_CRATE;
use metaobjects_codegen::writer::{CodeWriter, Manifest, RUSTFMT_TOML, file, item, toml_string};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 1;

/// The line every generated Rust file starts with.
pub const BANNER: &str = concat!(
    "// ",
    metaobjects_codegen::emitted::generated_header!("security-tests")
);

const MANIFEST_BANNER: &str = metaobjects_codegen::emitted::generated_header!("security-tests");

const KNOWN_OPTIONS: &[&str] = &["apiPrefix", "expose", "surface"];

/// The security-tests generator (with default options: empty prefix, `service` surface).
///
/// Pass options via `metaobjects.config.json` (`apiPrefix`, `expose`, `surface`) or construct
/// [`ConfiguredSecurityTests`] directly.
#[derive(Debug, Clone, Copy, Default)]
pub struct SecurityTestsGenerator;

/// The security-tests generator configured with explicit options.
#[derive(Debug, Clone)]
pub struct ConfiguredSecurityTests {
    pub api_prefix: String,
    pub expose: Option<Vec<String>>,
    pub surface: SecurityTestSurface,
}

impl Default for ConfiguredSecurityTests {
    fn default() -> Self {
        Self {
            api_prefix: String::new(),
            expose: None,
            surface: SecurityTestSurface::Service,
        }
    }
}

impl ConfiguredSecurityTests {
    pub fn with_api_prefix(mut self, prefix: impl Into<String>) -> Self {
        self.api_prefix = prefix.into();
        self
    }

    pub fn with_expose(mut self, verbs: Vec<String>) -> Self {
        self.expose = Some(verbs);
        self
    }

    pub fn with_surface(mut self, surface: SecurityTestSurface) -> Self {
        self.surface = surface;
        self
    }
}

fn configure_from(
    base: &ConfiguredSecurityTests,
    name: &str,
    options: &Options,
) -> Result<Box<dyn Generator>, GenError> {
    if options.keys().any(|k| !KNOWN_OPTIONS.contains(&k.as_str())) {
        return Err(unknown_options(name, options, KNOWN_OPTIONS));
    }
    let mut next = base.clone();
    if let Some(v) = options.get("apiPrefix") {
        let Some(s) = v.as_str() else {
            return Err(GenError::new(
                ERR_UNKNOWN_OPTION,
                "security-tests: option \"apiPrefix\" must be a string",
            ));
        };
        next.api_prefix = s.to_string();
    }
    if let Some(v) = options.get("expose") {
        let Some(arr) = v.as_array() else {
            return Err(GenError::new(
                ERR_UNKNOWN_OPTION,
                "security-tests: option \"expose\" must be an array of CRUD verbs",
            ));
        };
        let mut verbs = Vec::with_capacity(arr.len());
        for item in arr {
            let Some(s) = item.as_str() else {
                return Err(GenError::new(
                    ERR_UNKNOWN_OPTION,
                    "security-tests: every entry of \"expose\" must be a string",
                ));
            };
            if !CRUD_VERBS.contains(&s) {
                return Err(GenError::new(
                    ERR_UNKNOWN_OPTION,
                    format!(
                        "security-tests: unknown expose verb \"{s}\"; expected one of: {}",
                        CRUD_VERBS.join(", ")
                    ),
                ));
            }
            verbs.push(s.to_string());
        }
        next.expose = Some(verbs);
    }
    if let Some(v) = options.get("surface") {
        let Some(s) = v.as_str() else {
            return Err(GenError::new(
                ERR_UNKNOWN_OPTION,
                "security-tests: option \"surface\" must be \"service\" or \"all\"",
            ));
        };
        let Some(parsed) = SecurityTestSurface::parse(s) else {
            return Err(GenError::new(
                ERR_UNKNOWN_OPTION,
                format!("security-tests: unknown surface \"{s}\"; expected \"service\" or \"all\""),
            ));
        };
        next.surface = parsed;
    }
    Ok(Box::new(next))
}

impl Generator for SecurityTestsGenerator {
    fn name(&self) -> &str {
        "security-tests"
    }

    fn identity(&self) -> String {
        ConfiguredSecurityTests::default().identity()
    }

    fn configure(&self, options: &Options) -> Result<Box<dyn Generator>, GenError> {
        configure_from(&ConfiguredSecurityTests::default(), self.name(), options)
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        ConfiguredSecurityTests::default().generate(ctx)
    }
}

impl Generator for ConfiguredSecurityTests {
    fn name(&self) -> &str {
        "security-tests"
    }

    fn identity(&self) -> String {
        let expose = self
            .expose
            .as_ref()
            .map(|v| v.join(","))
            .unwrap_or_default();
        format!(
            "security-tests:{FORMAT}:{}:{}:{expose}",
            self.api_prefix,
            self.surface.as_str()
        )
    }

    fn configure(&self, options: &Options) -> Result<Box<dyn Generator>, GenError> {
        configure_from(self, self.name(), options)
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        let opts = SecurityTestPlanOptions {
            api_prefix: self.api_prefix.clone(),
            expose: self.expose.clone(),
            surface: self.surface,
            include_route_inventory: false,
        };
        let plan = security_test_plan_for_ctx(ctx, &opts)?;
        if plan.routes.is_empty() {
            return Ok(Vec::new());
        }
        Ok(vec![
            EmittedFile::new(format!("{SECURITY_TESTS_CRATE}/Cargo.toml"), cargo_toml()),
            EmittedFile::new(
                format!("{SECURITY_TESTS_CRATE}/rustfmt.toml"),
                RUSTFMT_TOML.to_string(),
            ),
            EmittedFile::new(
                format!("{SECURITY_TESTS_CRATE}/src/lib.rs"),
                lib_file(&plan),
            ),
        ])
    }
}

fn cargo_toml() -> String {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, SECURITY_TESTS_CRATE);
    m.entry(
        "description",
        &toml_string("Generated HTTP security test suite for MetaObjects axum routes."),
    );
    m.blank().table("dependencies");
    m.entry("axum", r#"{ version = "0.8", default-features = false }"#);
    m.entry("http", &toml_string("1"));
    m.entry("http-body-util", &toml_string("0.1"));
    m.entry("serde_json", &toml_string("1"));
    m.entry(
        "tower",
        r#"{ version = "0.5", default-features = false, features = ["util"] }"#,
    );
    m.finish()
}

fn sanitize_ident(s: &str) -> String {
    let mut out = String::new();
    let mut last_us = true;
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_us = false;
        } else if !last_us {
            out.push('_');
            last_us = true;
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() {
        "root".to_string()
    } else {
        snake(trimmed).trim_start_matches("r#").to_string()
    }
}

fn case_fn_name(index: usize, method: &str, path: &str, suffix: &str) -> String {
    format!(
        "case_{index:03}_{}_{}_{suffix}",
        method.to_ascii_lowercase(),
        sanitize_ident(path)
    )
}

fn query_pairs_expr(
    route: &SecurityTestRoute,
    extra: Option<(&str, String)>,
) -> Vec<(String, String)> {
    let mut merged: BTreeMap<String, String> = route.sample_query.clone();
    if let Some((k, v)) = extra {
        merged.insert(k.to_string(), v);
    }
    merged.into_iter().collect()
}

fn send_call_lines(
    w: &mut CodeWriter,
    route: &SecurityTestRoute,
    grants_expr: &str,
    extra_query: Option<(&str, String)>,
) {
    let entity = route.entity_name.as_deref().unwrap_or("");
    let method = route.method.as_str();
    let path_expr = if route.sample_params.is_empty() {
        format!("{}.to_string()", literal(&route.path))
    } else {
        let pairs: Vec<String> = route
            .sample_params
            .iter()
            .map(|(k, v)| format!("({}, {})", literal(k), literal(v)))
            .collect();
        format!(
            "resolve_path(harness, {}, {}, {}, &[{}])",
            literal(&route.path),
            literal(entity),
            literal(method),
            pairs.join(", ")
        )
    };
    let q = query_pairs_expr(route, extra_query);
    let uri_expr = if q.is_empty() {
        path_expr
    } else {
        let pairs: Vec<String> = q
            .iter()
            .map(|(k, v)| format!("({}, {})", literal(k), literal(v)))
            .collect();
        format!("with_query(&({path_expr}), &[{}])", pairs.join(", "))
    };
    let body_expr = match &route.sample_body {
        Some(v) => format!("Some({})", literal(&v.to_string())),
        None => "None".to_string(),
    };
    w.line(format!("let uri = {uri_expr};"));
    w.line(format!(
        "let (status, body) = send(harness, {}, &uri, {grants_expr}, {body_expr}).await;",
        literal(method)
    ));
}

fn fmt_escape(s: &str) -> String {
    s.replace('{', "{{").replace('}', "}}")
}

fn lib_file(plan: &SecurityTestPlan) -> String {
    let mut items = Vec::new();
    let mut head = CodeWriter::new();
    head.line("//! Generated HTTP security test suite (ADR-0066 Amendment 1).");
    head.line("//!");
    head.line("//! Proves over HTTP via `tower::ServiceExt::oneshot` (zero MetaObjects runtime");
    head.line("//! dependencies) that:");
    head.line("//!   1. Every guarded route answers `401` when no actor is supplied.");
    head.line("//!   2. Every guarded route answers `403` when the actor holds no permissions.");
    head.line("//!   3. Every guarded route accepts an actor holding its exact permission (status not 401/403).");
    head.line(format!(
        "//!   4. Every paginated list route refuses `limit={}` with `400` `limit_too_large`.",
        plan.max_limit + 1
    ));
    head.line("//!");
    head.line("//! Route inventory: axum's `Router` exposes no route table at runtime, so Rust");
    head.line("//! omits the `route_inventory` case (see `docs/ports/rust.md`).");
    if !plan.guarded {
        head.line("//!");
        head.line(
            "//! Note: `api.guard` is not \"required\" in `.metaobjects/config.json`, so derived",
        );
        head.line(
            "//! CRUD routes are unguarded and have no 401/403 checks here. Set `\"api\": { \"guard\": \"required\" }`",
        );
        head.line("//! to guard every generated CRUD route.");
    }
    head.line("//!");
    head.line(
        "//! What a green run does NOT prove: that your policy logic is right, or row ownership.",
    );
    head.blank();
    head.line("use axum::body::Body;");
    head.line("use http::{HeaderName, HeaderValue, Method, Request};");
    head.line("use http_body_util::BodyExt;");
    head.line("use tower::ServiceExt;");
    items.push(head.finish().expect("balanced"));

    items.push(
        item(|w| {
            w.line("/// Pagination ceiling asserted by `limit_too_large` checks.");
            w.line(format!("pub const MAX_LIMIT: u64 = {};", plan.max_limit));
        })
        .expect("balanced"),
    );

    items.push(
        item(|w| {
            w.line("/// One route in the generated security plan.");
            w.line("#[derive(Debug, Clone, Copy, PartialEq, Eq)]");
            w.block("pub struct RouteSpec {", |w| {
                w.line("pub method: &'static str,");
                w.line("pub path: &'static str,");
                w.line("pub permission: Option<&'static str>,");
                w.line("pub paginated: bool,");
            });
        })
        .expect("balanced"),
    );

    items.push(
        item(|w| {
            w.line("/// Every route derived from the model, in canonical `(path, method)` order.");
            w.block_with("pub const EXPECTED_ROUTES: &[RouteSpec] = &[", "];", |w| {
                for r in &plan.routes {
                    let perm = match &r.permission {
                        Some(p) => format!("Some({})", literal(p)),
                        None => "None".to_string(),
                    };
                    w.line(format!(
                        "RouteSpec {{ method: {}, path: {}, permission: {perm}, paginated: {} }},",
                        literal(r.method.as_str()),
                        literal(&r.path),
                        r.paginated
                    ));
                }
            });
        })
        .expect("balanced"),
    );

    items.push(
        item(|w| {
            w.line("/// Adopter-owned test harness (never written by this generator).");
            w.line("///");
            w.line("/// Implement this in your integration test crate and pass it to [`run_all`] or");
            w.line("/// [`security_test_suite!`].");
            w.block("pub trait SecurityHarness {", |w| {
                w.line("/// Build an in-process `axum::Router` serving the generated routes.");
                w.line("fn router(&self) -> axum::Router;");
                w.blank();
                w.line("/// Request headers for the caller:");
                w.line("/// - `None` — unauthenticated caller (no actor, must receive 401);");
                w.line("/// - `Some(&[])` — authenticated caller with no permissions (must receive 403);");
                w.line("/// - `Some(&[perm])` — caller holding exactly `perm` (must not receive 401/403).");
                w.line("fn headers(&self, grants: Option<&[&str]>) -> Vec<(String, String)>;");
                w.blank();
                w.line("/// Optional override for a `{param}` path segment.");
                w.block(
                    "fn sample_id(&self, _entity: &str, _param: &str, _method: &str) -> Option<String> {",
                    |w| {
                        w.line("None");
                    },
                );
            });
        })
        .expect("balanced"),
    );

    // A route gets a generated case only with a permission or pagination; helpers follow the cases.
    let needs_resolve = plan
        .routes
        .iter()
        .any(|r| !r.sample_params.is_empty() && (r.permission.is_some() || r.paginated));
    if needs_resolve {
        items.push(
            item(|w| {
                w.block(
                    "fn resolve_path<H: SecurityHarness + ?Sized>(harness: &H, template: &str, entity: &str, method: &str, defaults: &[(&str, &str)]) -> String {",
                    |w| {
                        w.line("let mut out = template.to_string();");
                        w.block("for &(param, default_val) in defaults {", |w| {
                            w.line("let val = harness.sample_id(entity, param, method).unwrap_or_else(|| default_val.to_string());");
                            w.line("out = out.replace(&format!(\"{{{param}}}\"), &val);");
                        });
                        w.line("out");
                    },
                );
            })
            .expect("balanced"),
        );
    }

    let needs_query = plan
        .routes
        .iter()
        .any(|r| r.paginated || (r.permission.is_some() && !r.sample_query.is_empty()));
    if needs_query {
        items.push(
            item(|w| {
                w.block("fn with_query(path: &str, pairs: &[(&str, &str)]) -> String {", |w| {
                    w.block("if pairs.is_empty() {", |w| {
                        w.line("return path.to_string();");
                    });
                    w.block("fn pct(s: &str) -> String {", |w| {
                        w.line("let mut out = String::new();");
                        w.block("for b in s.bytes() {", |w| {
                            w.line("if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') { out.push(b as char); } else { out.push_str(&format!(\"%{b:02X}\")); }");
                        });
                        w.line("out");
                    });
                    w.line("let query: Vec<String> = pairs.iter().map(|(k, v)| format!(\"{}={}\", pct(k), pct(v))).collect();");
                    w.line("let sep = if path.contains('?') { '&' } else { '?' };");
                    w.line("format!(\"{path}{sep}{}\", query.join(\"&\"))");
                });
            })
            .expect("balanced"),
        );
    }

    items.push(
        item(|w| {
            w.block(
                "async fn send<H: SecurityHarness + ?Sized>(harness: &H, method: &str, uri: &str, grants: Option<&[&str]>, body: Option<&str>) -> (u16, String) {",
                |w| {
                    w.line("let app = harness.router();");
                    w.line("let mut builder = Request::builder().method(method.parse::<Method>().expect(\"valid HTTP method\")).uri(uri);");
                    w.block("if body.is_some() {", |w| {
                        w.line("builder = builder.header(\"content-type\", \"application/json\");");
                    });
                    w.block("for (k, v) in harness.headers(grants) {", |w| {
                        w.line("let name = HeaderName::from_bytes(k.as_bytes()).expect(\"valid header name\");");
                        w.line("let value = HeaderValue::from_str(&v).expect(\"valid header value\");");
                        w.line("builder = builder.header(name, value);");
                    });
                    w.line("let req_body = match body { Some(b) => Body::from(b.to_string()), None => Body::empty() };");
                    w.line("let req = builder.body(req_body).expect(\"valid HTTP request\");");
                    w.line("let res = app.oneshot(req).await.expect(\"router oneshot\");");
                    w.line("let status = res.status().as_u16();");
                    w.line("let bytes = res.into_body().collect().await.expect(\"read body\").to_bytes();");
                    w.line("(status, String::from_utf8_lossy(&bytes).into_owned())");
                },
            );
        })
        .expect("balanced"),
    );

    let mut fn_names: Vec<String> = Vec::new();
    let mut case_index = 0usize;

    for r in &plan.routes {
        let method = r.method.as_str();
        let path_fmt = fmt_escape(&r.path);
        if let Some(perm) = &r.permission {
            let perm_fmt = fmt_escape(perm);
            // 1. unauthenticated -> 401
            let fn_401 = case_fn_name(case_index, method, &r.path, "unauthenticated");
            case_index += 1;
            fn_names.push(fn_401.clone());
            items.push(
                item(|w| {
                    w.line(format!("/// `{method} {}` — no actor must answer `401`.", r.path));
                    w.block(
                        format!("pub async fn {fn_401}<H: SecurityHarness + ?Sized>(harness: &H) {{"),
                        |w| {
                            send_call_lines(w, r, "None", None);
                            w.line(format!(
                                "assert_eq!(status, 401, \"{method} {path_fmt} (no actor): expected 401, got {{status}} ({{body}})\");"
                            ));
                        },
                    );
                })
                .expect("balanced"),
            );

            // 2. forbidden -> 403
            let fn_403 = case_fn_name(case_index, method, &r.path, "forbidden");
            case_index += 1;
            fn_names.push(fn_403.clone());
            items.push(
                item(|w| {
                    w.line(format!(
                        "/// `{method} {}` — actor without permission must answer `403`.",
                        r.path
                    ));
                    w.block(
                        format!("pub async fn {fn_403}<H: SecurityHarness + ?Sized>(harness: &H) {{"),
                        |w| {
                            send_call_lines(w, r, "Some(&[])", None);
                            w.line(format!(
                                "assert_eq!(status, 403, \"{method} {path_fmt} (no grants): expected 403, got {{status}} ({{body}})\");"
                            ));
                        },
                    );
                })
                .expect("balanced"),
            );

            // 3. granted -> not 401/403
            let fn_ok = case_fn_name(case_index, method, &r.path, "granted");
            case_index += 1;
            fn_names.push(fn_ok.clone());
            items.push(
                item(|w| {
                    w.line(format!(
                        "/// `{method} {}` — actor holding `{perm}` must not be refused (status not 401/403).",
                        r.path
                    ));
                    w.block(
                        format!("pub async fn {fn_ok}<H: SecurityHarness + ?Sized>(harness: &H) {{"),
                        |w| {
                            send_call_lines(w, r, &format!("Some(&[{}])", literal(perm)), None);
                            w.line(format!(
                                "assert!(status != 401 && status != 403, \"{method} {path_fmt} (with {perm_fmt}): expected non-401/403, got {{status}} ({{body}})\");"
                            ));
                        },
                    );
                })
                .expect("balanced"),
            );
        }

        if r.paginated {
            let over_limit = plan.max_limit + 1;
            let fn_lim = case_fn_name(case_index, method, &r.path, "limit_too_large");
            case_index += 1;
            fn_names.push(fn_lim.clone());
            let grants_expr = match &r.permission {
                Some(perm) => format!("Some(&[{}])", literal(perm)),
                None => "None".to_string(),
            };
            items.push(
                item(|w| {
                    w.line(format!(
                        "/// `{method} {}?limit={over_limit}` — must answer `400` `limit_too_large`.",
                        r.path
                    ));
                    w.block(
                        format!("pub async fn {fn_lim}<H: SecurityHarness + ?Sized>(harness: &H) {{"),
                        |w| {
                            send_call_lines(w, r, &grants_expr, Some(("limit", over_limit.to_string())));
                            w.line(format!(
                                "assert_eq!(status, 400, \"{method} {path_fmt}?limit={over_limit}: expected 400, got {{status}} ({{body}})\");"
                            ));
                            w.line("let parsed: serde_json::Value = serde_json::from_str(&body).expect(\"400 limit_too_large JSON body\");");
                            w.line(format!(
                                "assert_eq!(parsed.get(\"error\").and_then(|v| v.as_str()), Some(\"limit_too_large\"), \"{method} {path_fmt}?limit={over_limit}: expected limit_too_large, got {{body}}\");"
                            ));
                        },
                    );
                })
                .expect("balanced"),
            );
        }
    }

    items.push(
        item(|w| {
            w.line("/// Run every generated security check sequentially against `harness`.");
            w.block(
                "pub async fn run_all<H: SecurityHarness + ?Sized>(harness: &H) {",
                |w| {
                    if fn_names.is_empty() {
                        w.line("let _ = harness;");
                    } else {
                        for name in &fn_names {
                            w.line(format!("{name}(harness).await;"));
                        }
                    }
                },
            );
        })
        .expect("balanced"),
    );

    items.push(
        item(|w| {
            w.line("/// Expand one `#[tokio::test]` per generated security check in an integration test file.");
            w.line("#[macro_export]");
            w.block("macro_rules! security_test_suite {", |w| {
                w.block_with("($harness:expr) => {", "};", |w| {
                    for name in &fn_names {
                        w.line("#[tokio::test]");
                        w.block(format!("async fn {name}() {{"), |w| {
                            w.line("let harness = $harness;");
                            w.line(format!("$crate::{name}(&harness).await;"));
                        });
                    }
                });
            });
        })
        .expect("balanced"),
    );

    file(BANNER, &items)
}
