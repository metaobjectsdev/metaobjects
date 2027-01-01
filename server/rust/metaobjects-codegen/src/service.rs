//! The `service` generator: the service layer (ADR-0067 layer 4), one crate per package, over
//! the `repository` generator's data access.
//!
//! For the package `acme::purchasing` it writes:
//!
//! ```text
//! <out>/acme_purchasing_service/Cargo.toml       the crate
//! <out>/acme_purchasing_service/src/lib.rs       PurchasingService, its traits and its error
//! <out>/acme_purchasing_service/src/<type>.rs    one entity's operations
//! <out>/acme_purchasing_service/src/operations.rs the package's declared operations
//! <out>/acme_purchasing_service/src/model_names.rs the model's names, when a `@jsonName` is seen
//! <out>/meta_service/                            what every service crate shares
//! ```
//!
//! `PurchasingService<D, A, ...>` holds the store (`D`, a `meta_service::Db`: an
//! `sqlx::PgPool` or `sqlx::SqlitePool`) and the hand-written pieces it calls, each a generated
//! trait: `PurchasingPolicy` (asked at every permission point, when the package has one),
//! `PurchasingBodies` (a body per declared operation, when it declares one), `PurchasingHooks`
//! (before and after each derived write) and `PurchasingEvents` (told of every write). The actor
//! is the type parameter `A`, passed through untouched to each of them. `()` is the hooks and
//! the events that do nothing.
//!
//! Per stored entity: `list_<type>` and `get_<type>` (a page, and one row by key), and for one
//! that is written `create_<type>`, `update_<type>` and `delete_<type>`; per many-to-many
//! relationship `<relation>_of_<type>`; per transition that derives a command (ADR-0066 §2,
//! under `rules.lifecycle.commands`) `<transition>_<type>`. Per declared operation, its name in
//! snake case. Every write runs in one transaction, and has an `_in` twin that runs on a
//! caller's connection, inside the caller's transaction. A write checks in ADR-0066 §6's order:
//! load the row under a row lock (`not_found`), the permission point (`forbidden`), the state
//! (`invalid_transition`), the body, the guarded update, the event hook. A create starts each
//! lifecycle in its initial state under `rules.lifecycle.create: initial`, and a generic update
//! never moves one (`state_managed`). Every operation answers `Result<T, <Type>Error>`; a
//! refusal anywhere rolls the whole transaction back.
//!
//! It names the model crate's types (`entity`), the rules crate's names (`rules-names`), the
//! contract crate's operation shapes (`contract-types`) and the store crate's functions
//! (`repository`), so it runs with those four.

use std::collections::BTreeSet;

use metaobjects_codegen::emitted::{
    SERVICE_RS, apply_timers_crate, model_has_text_sort_case, service_rs, service_rs_timed,
};
use metaobjects_codegen::generator::{EmittedFile, GenContext, GenError, Generator};
use metaobjects_codegen::layers::service::{
    ModelHeld, ModelNames, SERVICE_CRATE, ServiceEntity, ServiceLifecycle, ServiceMove,
    ServiceOperation, ServicePackage, ServiceStamp, service_packages,
};
use metaobjects_codegen::names::{literal, pascal, snake, type_ident};
use metaobjects_codegen::plan::{Presence, STORE_CRATE, SUPPORT_CRATE, dep_spec};
use metaobjects_codegen::writer::{
    CodeWriter, Manifest, RUST_INDENT, RUSTFMT_TOML, file, fixed, item, list, padded, piece,
    sibling_dep, toml_string,
};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 3;

/// The line every generated Rust file starts with.
pub const BANNER: &str = concat!(
    "// ",
    metaobjects_codegen::emitted::generated_header!("service")
);

const MANIFEST_BANNER: &str = metaobjects_codegen::emitted::generated_header!("service");

/// The `sqlx` the service crate is written for.
const SQLX: &str = r#"{ version = "0.8", default-features = false, features = ["runtime-tokio"] }"#;

/// The service generator.
#[derive(Debug, Clone, Copy, Default)]
pub struct ServiceGenerator;

impl Generator for ServiceGenerator {
    fn name(&self) -> &str {
        "service"
    }

    fn identity(&self) -> String {
        format!("service:{FORMAT}")
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        self.render(ctx)
    }
}

impl ServiceParts for ServiceGenerator {}

/// The pieces of the service generator's output, one method each (ADR-0063 item 7). Each
/// default is the shipped piece: implement this for a generator of your own, override the
/// piece you want changed, and have its [`Generator::generate`] return `self.render(ctx)`. Not
/// a stability contract: the methods may change in a minor release, and the CHANGELOG says
/// when.
pub trait ServiceParts {
    /// Every file: one service crate per package with a stored entity, and the shared crate.
    fn render(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        render(self, ctx)
    }

    /// The shared crate's files.
    fn service_crate(&self) -> Vec<EmittedFile> {
        service_crate()
    }

    /// A service crate's `Cargo.toml`.
    fn manifest(&self, s: &ServicePackage) -> String {
        cargo_toml(s)
    }

    /// A service crate's `src/lib.rs`: the service type, its traits and its error.
    fn lib_file(&self, s: &ServicePackage) -> String {
        lib_file(s)
    }

    /// One entity's operations.
    fn entity_file(&self, s: &ServicePackage, e: &ServiceEntity) -> String {
        entity_file(s, e)
    }

    /// The package's declared operations.
    fn operations_file(&self, s: &ServicePackage) -> String {
        operations_file(s)
    }

    /// The model's names for the rows and inputs hand-written code is handed as JSON.
    fn model_names_file(&self, s: &ServicePackage) -> String {
        model_names_file(s)
    }
}

/// The shipped [`ServiceParts::render`], through `parts`.
pub fn render<P: ServiceParts + ?Sized>(
    parts: &P,
    ctx: &GenContext<'_>,
) -> Result<Vec<EmittedFile>, GenError> {
    let mut files = Vec::new();
    for s in service_packages(ctx)? {
        let file = |rel: &str, text: String| EmittedFile::new(format!("{}/{rel}", s.name), text);
        files.push(file("Cargo.toml", parts.manifest(&s)));
        files.push(file("rustfmt.toml", RUSTFMT_TOML.to_string()));
        files.push(file("src/lib.rs", parts.lib_file(&s)));
        for e in &s.entities {
            files.push(
                file(
                    &format!("src/{}.rs", e.store.module),
                    parts.entity_file(&s, e),
                )
                .from_node(ctx.tree.resolution_key(e.store.node)),
            );
        }
        if !s.operations.is_empty() {
            files.push(file("src/operations.rs", parts.operations_file(&s)));
        }
        if !s.model_names.is_empty() {
            files.push(file("src/model_names.rs", parts.model_names_file(&s)));
        }
    }
    if !files.is_empty() {
        let mut crate_files = parts.service_crate();
        if model_has_text_sort_case(ctx.tree, ctx.root) {
            for f in &mut crate_files {
                if f.path == format!("{SERVICE_CRATE}/src/lib.rs") {
                    f.content = fixed(BANNER, &service_rs(true));
                }
            }
        }
        if ctx.collection.config.timers_generate() {
            apply_timers_crate(&mut crate_files, SERVICE_CRATE, service_rs_timed);
        }
        files.extend(crate_files);
    }
    Ok(files)
}

/// The shipped [`ServiceParts::service_crate`]: `meta_service`.
pub fn service_crate() -> Vec<EmittedFile> {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, SERVICE_CRATE);
    m.entry(
        "description",
        &toml_string("The service layer mechanics of the generated MetaObjects service crates."),
    );
    m.blank().table("features");
    m.entry("default", r#"["postgres", "sqlite"]"#);
    m.entry("postgres", r#"["sqlx/postgres", "meta_store/postgres"]"#);
    m.entry("sqlite", r#"["sqlx/sqlite", "meta_store/sqlite"]"#);
    m.blank().table("dependencies");
    m.entry(
        STORE_CRATE,
        &format!("{{ path = \"../{STORE_CRATE}\", default-features = false }}"),
    );
    m.entry(SUPPORT_CRATE, &sibling_dep(SUPPORT_CRATE));
    m.entry(
        "chrono",
        r#"{ version = "0.4", default-features = false, features = ["clock"] }"#,
    );
    m.entry("serde", &toml_string("1"));
    m.entry("serde_json", &toml_string("1"));
    m.entry("sqlx", SQLX);
    let file = |name: &str, text: String| EmittedFile::new(format!("{SERVICE_CRATE}/{name}"), text);
    vec![
        file("Cargo.toml", m.finish()),
        file("rustfmt.toml", RUSTFMT_TOML.to_string()),
        file("src/lib.rs", fixed(BANNER, SERVICE_RS)),
    ]
}

/// The shipped [`ServiceParts::manifest`].
pub fn cargo_toml(s: &ServicePackage) -> String {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, &s.name);
    let package = if s.package.is_empty() {
        "the model's"
    } else {
        s.package.as_str()
    };
    m.entry(
        "description",
        &toml_string(&format!(
            "The service layer of the MetaObjects package {package}."
        )),
    );
    m.blank().table("dependencies");
    m.entry(SERVICE_CRATE, &sibling_dep(SERVICE_CRATE));
    m.entry(STORE_CRATE, &sibling_dep(STORE_CRATE));
    m.entry(SUPPORT_CRATE, &sibling_dep(SUPPORT_CRATE));
    for dep in &s.deps {
        if dep != SUPPORT_CRATE {
            m.entry(dep, &dep_spec(&s.external_deps, dep));
        }
    }
    if !s.model_names.is_empty() {
        m.entry("serde", &toml_string("1"));
    }
    m.entry("serde_json", &toml_string("1"));
    m.finish()
}

// ---- model_names.rs --------------------------------------------------------------------------

/// The one conversion every table of `model_names.rs` goes through.
fn model_names_conversion(w: &mut CodeWriter) {
    w.text(
        r#"
        //! The model's names for what the policy and the event hook are handed (ADR-0079): a row and an
        //! input are written under their JSON names, and hand-written code reads the model's.

        #![allow(dead_code)]

        use serde::Serialize;
        use serde_json::Value;

        /// One type: each member whose name differs, or that holds a type with such a member, as its JSON
        /// name, its model name and what it holds.
        pub(crate) struct Names(&'static [(&'static str, &'static str, Held)]);

        /// What a member holds: a value, one object or a list of them, or a map of them.
        pub(crate) enum Held {
            Plain,
            Object(&'static Names),
            Map(&'static Names),
        }

        impl Names {
            /// `value` as JSON, under the model's names.
            pub(crate) fn of<T: Serialize>(&self, value: &T) -> Value {
                self.rename(serde_json::to_value(value).unwrap_or(Value::Null))
            }

            /// A new value, not a renaming in place: two members may exchange their names.
            fn rename(&self, value: Value) -> Value {
                match value {
                    Value::Array(items) => items.into_iter().map(|item| self.rename(item)).collect(),
                    Value::Object(members) => members
                        .into_iter()
                        .map(|(key, held)| self.member(key, held))
                        .collect::<serde_json::Map<_, _>>()
                        .into(),
                    other => other,
                }
            }

            fn member(&self, key: String, value: Value) -> (String, Value) {
                let Some((_, model, held)) = self.0.iter().find(|(json, ..)| *json == key) else {
                    return (key, value);
                };
                let value = match held {
                    Held::Plain => value,
                    Held::Object(of) => of.rename(value),
                    // The keys of a map are data and stay.
                    Held::Map(of) => match value {
                        Value::Object(entries) => entries
                            .into_iter()
                            .map(|(key, item)| (key, of.rename(item)))
                            .collect::<serde_json::Map<_, _>>()
                            .into(),
                        other => other,
                    },
                };
                (model.to_string(), value)
            }
        }
        "#,
    );
}

fn model_names_table(w: &mut CodeWriter, t: &ModelNames) {
    w.line("#[rustfmt::skip]");
    w.open(format!("pub(crate) static {}: Names = Names(&[", t.name));
    for m in &t.members {
        let held = match &m.held {
            ModelHeld::Plain => "Held::Plain".to_string(),
            ModelHeld::Object(of) => format!("Held::Object(&{of})"),
            ModelHeld::Map(of) => format!("Held::Map(&{of})"),
        };
        let (json, model) = (literal(&m.json_name), literal(&m.model));
        w.line(format!("({json}, {model}, {held}),"));
    }
    w.close("]);");
}

/// The shipped [`ServiceParts::model_names_file`].
pub fn model_names_file(s: &ServicePackage) -> String {
    let written = |build: &dyn Fn(&mut CodeWriter)| {
        let mut w = CodeWriter::new();
        build(&mut w);
        w.finish().expect("an item closes every block")
    };
    let mut items = vec![written(&model_names_conversion)];
    items.extend(
        s.model_names
            .iter()
            .map(|t| written(&|w| model_names_table(w, t))),
    );
    file(BANNER, &items)
}

/// `value`, a row or an input, as the policy and the event hook read it: JSON under the model's
/// names (ADR-0079).
fn shown(value: &str, names: Option<&String>) -> String {
    match names {
        Some(table) => format!("crate::model_names::{table}.of(&{value})"),
        None => format!("meta_service::json(&{value})"),
    }
}

// ---- lib.rs ----------------------------------------------------------------------------------

/// `path` as lib.rs names it: through its `model` and `contract` aliases.
fn short(s: &ServicePackage, path: &str) -> String {
    let mut out = path.replace(&format!("{}::", s.model), "model::");
    if let Some(c) = &s.contract {
        out = out.replace(&format!("{c}::"), "contract::");
    }
    out
}

/// `fn <name><'a>(&'a self, <params>) -> impl Future<Output = <out>> + Send + 'a`, a trait
/// method; `default` is the body of one the trait implements, else it ends in `;`.
fn trait_method(
    w: &mut CodeWriter,
    doc: &str,
    name: &str,
    params: &[String],
    out: &str,
    default: Option<&str>,
) {
    w.blank();
    w.prose(doc);
    let mut all = vec!["&'a self".to_string()];
    all.extend(params.iter().cloned());
    let ret = format!(" -> impl Future<Output = {out}> + Send + 'a");
    match default {
        None => {
            w.line(piece![
                format!("fn {name}<'a>"),
                list("(", all, ")"),
                format!("{ret};")
            ]);
        }
        Some(body) => {
            let head = piece![
                format!("fn {name}<'a>"),
                list("(", all.clone(), ")"),
                format!("{ret} {{")
            ];
            // rustfmt moves the brace to a line of its own when the broken signature's last
            // line and ` {` pass the width less the item's indent (its `rewrite_fn` budget).
            let one_line = w.fits(&format!("fn {name}<'a>({}){ret} {{", all.join(", ")));
            if !one_line
                && !w.fits(&format!("{RUST_INDENT}){ret} {{"))
                && w.fits(&format!("){ret}"))
            {
                w.line(piece![format!("fn {name}<'a>"), list("(", all, ")"), ret]);
                w.block("{", |w| {
                    w.line(body);
                });
            } else {
                w.block(head, |w| {
                    w.line(body);
                });
            }
        }
    }
}

/// The shipped [`ServiceParts::lib_file`].
pub fn lib_file(s: &ServicePackage) -> String {
    let stem = &s.stem;
    let svc = &s.service;
    let err = format!("{stem}Error");
    let label = if s.package.is_empty() {
        "the MetaObjects model that declares no package".to_string()
    } else {
        format!("the MetaObjects package `{}`", s.package)
    };
    let mut items = Vec::new();
    let mut head = CodeWriter::new();
    head.line(format!(
        "//! The service layer of {label} (ADR-0067 layer 4)."
    ));
    head.line("//!");
    head.line(format!(
        "//! [`{svc}`] runs each operation over the store crate, a write in one transaction,"
    ));
    head.line(
        "//! calling the hand-written pieces it is built with at their points: the policy, the",
    );
    head.line("//! bodies, the hooks and the event hook.");
    head.blank();
    let mut modules: Vec<&str> = s.entities.iter().map(|e| e.store.module.as_str()).collect();
    if !s.operations.is_empty() {
        modules.push("operations");
    }
    if !s.model_names.is_empty() {
        modules.push("model_names");
    }
    modules.sort_unstable();
    for m in modules {
        head.line(format!("mod {m};"));
    }
    head.blank();
    head.line("use std::future::Future;");
    head.blank();
    head.line(format!("use {} as model;", s.model));
    if let Some(c) = &s.contract {
        head.line(format!("use {c} as contract;"));
    }
    head.blank();
    head.line(
        "pub use meta_service::{BodyError, Cx, Db, Page, ServiceError, WriteEvent, WriteKind};",
    );
    items.push(head.finish().expect("a header opens no block"));
    let one =
        |build: &dyn Fn(&mut CodeWriter)| item(|w| build(w)).expect("an item closes every block");
    items.push(one(&|w| {
        w.prose("What every operation of the package answers an error with.");
        w.line(format!("pub type {err} = ServiceError;"));
    }));
    let conn = "C: meta_store::Conn + ?Sized";
    if s.has_policy {
        let rules = s.rules.as_deref().unwrap_or_default();
        items.push(one(&|w| {
            w.prose(
                "The policy: whether the actor may pass a permission point, given the loaded row and the validated input as JSON (none for derived CRUD points). Asked before anything is written; a refusal is 401 `unauthenticated` with no actor, 403 `forbidden` with one. Who holds a permission is data, so the answer is the application's.",
            );
            w.block(format!("pub trait {stem}Policy<A, {conn}>: Send + Sync {{"), |w| {
                trait_method(
                    w,
                    "Whether `actor` may pass the point that asks about `permission`.",
                    "allows",
                    &[
                        format!("permission: {rules}::Permission"),
                        "actor: Option<&'a A>".to_string(),
                        "row: Option<&'a serde_json::Value>".to_string(),
                        "input: Option<&'a serde_json::Value>".to_string(),
                        "conn: &'a mut C".to_string(),
                    ],
                    &format!("Result<bool, {err}>"),
                    None,
                );
            });
        }));
    }
    if s.has_bodies() {
        for o in &s.operations {
            if !o.moves.is_empty() {
                let moves = format!("{}Move", o.stem);
                items.push(one(&|w| {
                    w.prose(&format!(
                        "The move the body of `{}` chose (`@transitions`), or none.",
                        o.names.name
                    ));
                    w.line("#[derive(Debug, Clone, Copy, PartialEq, Eq)]");
                    w.block(format!("pub enum {moves} {{"), |w| {
                        for m in &o.moves {
                            w.line(format!("{},", type_ident(&pascal(&m.name))));
                        }
                        w.line("None,");
                    });
                }));
                if o.has_output && !o.output_is_row {
                    items.push(one(&|w| {
                        w.prose(&format!(
                            "What the body of `{}` returns: its move and its output.",
                            o.names.name
                        ));
                        w.line("#[derive(Debug, Clone)]");
                        w.block(format!("pub struct {}Outcome {{", o.stem), |w| {
                            w.line(format!("pub transition: {moves},"));
                            w.line(format!("pub output: contract::{}Output,", o.stem));
                        });
                    }));
                }
            }
            items.push(one(&|w| {
                w.prose(&format!("What the body of `{}` answers.", o.names.name));
                w.assign(
                    &format!("pub type {}Answer =", o.stem),
                    format!(
                        "Result<{}, BodyError<contract::{}BusinessError>>;",
                        short(s, &body_output(s, o)),
                        o.stem
                    ),
                );
            }));
        }
        items.push(one(&|w| {
            w.prose(
                "The bodies of the package's declared operations (ADR-0066 §1): what each does, between the checks the service makes before it and the guarded update and the event hook after. A body runs on the operation's connection, inside its transaction for a command.",
            );
            w.block(format!("pub trait {stem}Bodies<A, {conn}>: Send + Sync {{"), |w| {
                for o in &s.operations {
                    let mut params = Vec::new();
                    if o.has_input {
                        params.push(format!("input: &'a contract::{}Input", o.stem));
                    }
                    if o.keyed {
                        let e = &s.entities[o.target.expect("a keyed operation has a target")];
                        params.push(format!("row: &'a {}", short(s, &e.store.row)));
                    } else if o.loads() {
                        let e = &s.entities[o.target.expect("a key list has a target")];
                        params.push(format!("rows: &'a [{}]", short(s, &e.store.row)));
                    }
                    if o.many && !o.command() {
                        params.push("query: &'a meta_store::Query".to_string());
                    }
                    params.push("cx: Cx<'a, A, C>".to_string());
                    let kind = if o.command() { "command" } else { "query" };
                    trait_method(
                        w,
                        &format!("The body of `{}` (a {kind}).", o.names.name),
                        &o.function,
                        &params,
                        &format!("{}Answer", o.stem),
                        None,
                    );
                }
            });
        }));
    }
    let writable: Vec<&ServiceEntity> = s.entities.iter().filter(|e| e.writable()).collect();
    if !writable.is_empty() {
        let variants = |w: &mut CodeWriter, after: bool| {
            // (the tuple variant, or the struct variant's name and fields), in model order.
            let mut list: Vec<(String, Vec<String>)> = Vec::new();
            for e in &writable {
                let row = short(s, &e.store.row);
                let ty = e.variant();
                list.push((
                    if after {
                        format!("Create{ty}(&'a {row}),")
                    } else {
                        format!("Create{ty}(&'a mut {}),", short(s, &e.store.create))
                    },
                    Vec::new(),
                ));
                if e.store.key.is_none() || e.store.append_only {
                    continue;
                }
                let fields = if after {
                    vec![format!("row: &'a {row}"), format!("previous: &'a {row}")]
                } else {
                    vec![
                        format!("patch: &'a mut {}", short(s, &e.store.patch)),
                        format!("current: &'a {row}"),
                    ]
                };
                list.push((format!("Update{ty}"), fields));
                list.push((format!("Delete{ty}(&'a {row}),"), Vec::new()));
            }
            // rustfmt breaks every struct variant of an enum once one of them does not fit.
            let one_line =
                |name: &str, fields: &[String]| format!("{name} {{ {} }},", fields.join(", "));
            let broken = list
                .iter()
                .any(|(name, fields)| !fields.is_empty() && !w.fits(&one_line(name, fields)));
            for (name, fields) in &list {
                if fields.is_empty() {
                    w.line(name.as_str());
                } else if broken {
                    w.block_with(format!("{name} {{"), "},", |w| {
                        for f in fields {
                            w.line(format!("{f},"));
                        }
                    });
                } else {
                    w.line(one_line(name, fields));
                }
            }
        };
        items.push(one(&|w| {
            w.prose(
                "A derived write, as its before hook is told of it: the input or patch to write, which the hook may change, and the row an update or a delete starts from.",
            );
            w.block(format!("pub enum {stem}Before<'a> {{"), |w| {
                variants(w, false);
            });
        }));
        items.push(one(&|w| {
            w.prose(
                "A derived write, as its after hook is told of it: the row written, the row before an update, and the row a delete removed.",
            );
            w.block(format!("pub enum {stem}After<'a> {{"), |w| {
                variants(w, true);
            });
        }));
    }
    items.push(one(&|w| {
        w.prose(
            "The hooks around each derived write, in its transaction: the before hook may change the input or patch or refuse, the after hook may refuse, and a refusal undoes the write. Each does nothing unless implemented; `()` implements neither.",
        );
        w.block(format!("pub trait {stem}Hooks<A, {conn}>: Send + Sync {{"), |w| {
            if writable.is_empty() {
                return;
            }
            let cx = "_cx: Cx<'a, A, C>".to_string();
            let ok = format!("Result<(), {err}>");
            trait_method(w, "Before a create, an update or a delete, after the row is loaded and before it is validated.", "before",
                &[format!("_write: {stem}Before<'a>"), cx.clone()], &ok, Some("async { Ok(()) }"));
            trait_method(w, "After a create, an update or a delete, before the event hook.", "after",
                &[format!("_write: {stem}After<'a>"), cx], &ok, Some("async { Ok(()) }"));
        });
    }));
    items.push(one(&|w| {
        w.line(format!(
            "impl<A: Sync, {conn}> {stem}Hooks<A, C> for () {{}}"
        ));
    }));
    items.push(one(&|w| {
        w.prose(
            "The event hook: told of every write last, inside its transaction, so a refusal undoes the write. `()` is the one that does nothing.",
        );
        w.block(format!("pub trait {stem}Events<A, {conn}>: Send + Sync {{"), |w| {
            trait_method(w, "One write.", "on_write",
                &["_event: &'a WriteEvent<'a, A>".to_string(), "_conn: &'a mut C".to_string()],
                &format!("Result<(), {err}>"), Some("async { Ok(()) }"));
        });
    }));
    items.push(one(&|w| {
        w.line(format!(
            "impl<A: Sync, {conn}> {stem}Events<A, C> for () {{}}"
        ));
    }));

    // The service type.
    let base: Vec<&str> = s
        .params()
        .into_iter()
        .filter(|p| *p != "H" && *p != "E")
        .collect();
    let base = base.join(", ");
    let params = s.generics();
    let mut fields = vec!["db"];
    if s.has_policy {
        fields.push("policy");
    }
    if s.has_bodies() {
        fields.push("bodies");
    }
    items.push(one(&|w| {
        w.prose(&format!(
            "The service of {label}: `D` the store, `A` the actor{}{}, `H` the hooks and `E` the event hook.",
            if s.has_policy { ", `P` the policy" } else { "" },
            if s.has_bodies() { ", `B` the bodies" } else { "" },
        ));
        w.block(format!("pub struct {svc}<{base}, H = (), E = ()> {{"), |w| {
            for (f, t) in [("db", "D"), ("policy", "P"), ("bodies", "B"), ("hooks", "H"), ("events", "E")] {
                if f == "db" || f == "hooks" || f == "events" || fields.contains(&f) {
                    w.line(format!("pub {f}: {t},"));
                }
            }
            w.line("actor: std::marker::PhantomData<fn(&A)>,");
        });
    }));
    let ctor: Vec<String> = fields
        .iter()
        .map(|f| format!("{f}: {}", f[..1].to_uppercase()))
        .collect();
    items.push(one(&|w| {
        w.block(format!("impl<{base}> {svc}<{base}> {{"), |w| {
            w.prose("A service with no hooks and no event hook.");
            w.block(
                piece!["pub fn new", list("(", ctor.clone(), ")"), " -> Self {"],
                |w| {
                    let mut lit: Vec<String> = fields.iter().map(|f| (*f).to_string()).collect();
                    lit.extend([
                        "hooks: ()".to_string(),
                        "events: ()".to_string(),
                        "actor: std::marker::PhantomData".to_string(),
                    ]);
                    w.line(piece![format!("{svc} "), padded("{", lit, "}")]);
                },
            );
        });
    }));
    items.push(one(&|w| {
        w.block(format!("impl<{params}> {svc}<{params}> {{"), |w| {
            for (what, other, ty) in [
                ("hooks", "hooks", params.replacen(", H, E", ", H2, E", 1)),
                (
                    "event hook",
                    "events",
                    params.replacen(", H, E", ", H, E2", 1),
                ),
            ] {
                let g = if other == "hooks" { "H2" } else { "E2" };
                let mut lit: Vec<String> =
                    fields.iter().map(|f| format!("{f}: self.{f}")).collect();
                for f in ["hooks", "events"] {
                    lit.push(if f == other {
                        f.to_string()
                    } else {
                        format!("{f}: self.{f}")
                    });
                }
                lit.push("actor: std::marker::PhantomData".to_string());
                w.blank();
                w.prose(&format!("The service with these {what}."));
                w.block(
                    format!("pub fn with_{other}<{g}>(self, {other}: {g}) -> {svc}<{ty}> {{"),
                    |w| {
                        w.line(piece![format!("{svc} "), padded("{", lit, "}")]);
                    },
                );
            }
        });
    }));
    // An alias nothing names would be an unused import.
    let rest = items[1..].concat();
    if !rest.contains("model::") {
        items[0] = items[0].replace(&format!("use {} as model;\n", s.model), "");
    }
    file(BANNER, &items)
}

/// What a declared operation's body returns.
fn body_output(s: &ServicePackage, o: &ServiceOperation) -> String {
    let contract = s.contract.as_deref().unwrap_or_default();
    let output = format!("{contract}::{}Output", o.stem);
    if !o.moves.is_empty() {
        return if o.has_output && !o.output_is_row {
            format!("crate::{}Outcome", o.stem)
        } else {
            format!("crate::{}Move", o.stem)
        };
    }
    if o.has_output && !o.output_is_row {
        output
    } else if o.command() {
        "()".to_string()
    } else {
        "serde_json::Value".to_string()
    }
}

/// What a declared operation answers.
fn answer(s: &ServicePackage, o: &ServiceOperation) -> String {
    let contract = s.contract.as_deref().unwrap_or_default();
    if o.output_is_row {
        return s.entities[o.target.expect("a row output has a target")]
            .store
            .row
            .clone();
    }
    if o.has_output {
        return format!("{contract}::{}Output", o.stem);
    }
    if o.command() {
        "()".to_string()
    } else {
        "serde_json::Value".to_string()
    }
}

// ---- operations --------------------------------------------------------------------------------

/// How a file names the things its bodies use.
struct Names {
    /// The store module: `store` in an entity's file, the module's own name elsewhere.
    store: String,
    /// The row type: `Row` in an entity's file, its path elsewhere.
    row: String,
    /// The entity's rules module and the alias the file names it by.
    rules: Option<(String, String)>,
}

impl Names {
    /// `path` (a rules crate path) through the file's alias.
    fn rules_path(&self, path: &str) -> String {
        match &self.rules {
            Some((full, alias)) => path.replacen(full.as_str(), alias, 1),
            None => path.to_string(),
        }
    }
}

/// A method body: statements and blocks, which [`Body::write`] lays out through the writer.
#[derive(Default)]
struct Body(Vec<Stmt>);

enum Stmt {
    Line(String),
    Assign {
        head: String,
        rhs: String,
    },
    Block {
        head: String,
        body: Body,
        tail: String,
    },
}

impl Body {
    fn line(&mut self, text: impl Into<String>) -> &mut Self {
        self.0.push(Stmt::Line(text.into()));
        self
    }

    fn assign(&mut self, head: impl Into<String>, rhs: impl Into<String>) -> &mut Self {
        self.0.push(Stmt::Assign {
            head: head.into(),
            rhs: rhs.into(),
        });
        self
    }

    /// `head`, the statements `build` adds one level in, then `tail`.
    fn block(
        &mut self,
        head: impl Into<String>,
        tail: &str,
        build: impl FnOnce(&mut Body),
    ) -> &mut Self {
        let mut body = Body::default();
        build(&mut body);
        self.0.push(Stmt::Block {
            head: head.into(),
            body,
            tail: tail.to_string(),
        });
        self
    }

    fn append(&mut self, other: Body) -> &mut Self {
        self.0.extend(other.0);
        self
    }

    fn write(&self, w: &mut CodeWriter) {
        for s in &self.0 {
            match s {
                Stmt::Line(text) => {
                    w.line(text.as_str());
                }
                Stmt::Assign { head, rhs } => {
                    w.assign(head, rhs.as_str());
                }
                Stmt::Block { head, body, tail } => {
                    w.block_with(head.as_str(), tail.as_str(), |w| body.write(w));
                }
            }
        }
    }
}

/// The `impl` block a file holds its methods in, as one item.
fn impl_block(s: &ServicePackage, body: impl FnOnce(&mut CodeWriter)) -> String {
    let params = s.generics();
    item(|w| {
        w.where_block(
            format!("impl<{params}> crate::{}<{params}>", s.service),
            &s.bounds(),
            body,
        );
    })
    .expect("an impl block closes every block")
}

/// `pub async fn <name>(&self, <params>) -> Result<<ret>, ServiceError> { <body> }`.
fn method(w: &mut CodeWriter, doc: &str, name: &str, params: &[String], ret: &str, body: &Body) {
    w.blank();
    w.prose(doc);
    let mut all = vec!["&self".to_string()];
    all.extend(params.iter().cloned());
    let head = piece![
        format!("pub async fn {name}"),
        list("(", all, ")"),
        format!(" -> Result<{ret}, ServiceError> {{")
    ];
    w.block(head, |w| body.write(w));
}

/// Wrap `body` in a call-timer layer when `timers_on` is true; unchanged when off.
fn timed_body(timers_on: bool, model_name: &str, kind: &str, body: Body) -> Body {
    if !timers_on {
        return body;
    }
    let mut wrapped = Body::default();
    wrapped.block("let timer_fut = async {", "};", |b| {
        b.append(body);
    });
    wrapped.line(format!(
        "meta_service::timed({}, {}, timer_fut).await",
        literal(model_name),
        literal(kind)
    ));
    wrapped
}

/// A write and its `_in` twin: the write opens a transaction and runs the twin in it.
fn write_pair(
    w: &mut CodeWriter,
    doc: &str,
    name: &str,
    params: &[String],
    ret: &str,
    body: Body,
    timer: Option<(&str, &str)>,
) {
    let outer: Vec<String> = params
        .iter()
        .map(|p| p.trim_start_matches("mut ").to_string())
        .collect();
    let args: Vec<String> = outer
        .iter()
        .map(|p| p.split(':').next().unwrap_or("").trim().to_string())
        .collect();
    let mut begin = Body::default();
    begin
        .line("let mut tx = self.db.begin().await?;")
        .line(format!(
            "let out = self.{name}_in(&mut *tx, {}).await;",
            args.join(", ")
        ))
        .line("meta_service::finish::<D, _>(tx, out).await");
    let (begin, inner_body) = match timer {
        Some((m, k)) => (timed_body(true, m, k, begin), timed_body(true, m, k, body)),
        None => (begin, body),
    };
    method(
        w,
        &format!("{doc} In one transaction."),
        name,
        &outer,
        ret,
        &begin,
    );
    let mut inner = vec!["conn: &mut D::Conn".to_string()];
    inner.extend(params.iter().cloned());
    method(
        w,
        &format!("`{name}` on `conn`, inside the caller's transaction."),
        &format!("{name}_in"),
        &inner,
        ret,
        &inner_body,
    );
}

/// The permission point: refuse unless the policy allows (`401 unauthenticated` with no actor,
/// `403 forbidden` with one; ADR-0066 Amendment 1 §3).
fn permission_check(
    s: &ServicePackage,
    permission: Option<&String>,
    row: Option<String>,
    input: Option<String>,
    conn: &str,
) -> Body {
    let mut b = Body::default();
    let Some(p) = permission else {
        b.line("// It is @public: no permission point.");
        return b;
    };
    let rules = s.rules.as_deref().unwrap_or_default();
    if let Some(json) = &row {
        b.assign("let row_json =", format!("{json};"));
    }
    if let Some(json) = &input {
        b.assign("let input_json =", format!("{json};"));
    }
    let (row_arg, input_arg) = if row.is_some() || input.is_some() {
        b.line(format!(
            "let seen = ({}, {});",
            if row.is_some() {
                "Some(&row_json)"
            } else {
                "None"
            },
            if input.is_some() {
                "Some(&input_json)"
            } else {
                "None"
            },
        ));
        ("seen.0", "seen.1")
    } else {
        ("None", "None")
    };
    b.assign("let permission =", format!("{rules}::Permission::{p};"))
        .line(format!(
            "let allowed = self.policy.allows(permission, actor, {row_arg}, {input_arg}, &mut *{conn});"
        ))
        .block("if !allowed.await? {", "}", |b| {
            b.line("return Err(meta_service::permission_refused(actor));");
        });
    b
}

/// The const a move's `@condition` is written in.
fn condition_const(operation: &str, m: &ServiceMove) -> String {
    format!(
        "{}_{}_CONDITION",
        snake(operation).to_uppercase(),
        snake(&m.name).to_uppercase()
    )
}

/// The consts of the conditions of `moves`.
fn condition_items(operation: &str, moves: &[&ServiceMove]) -> Vec<String> {
    moves
        .iter()
        .filter_map(|m| {
            let c = m.condition.as_ref()?;
            Some(
                item(|w| {
                    w.prose(&format!("The `@condition` of `{}`, as JSON.", m.name));
                    w.line(format!(
                        "const {}: &str = {};",
                        condition_const(operation, m),
                        raw_literal(c)
                    ));
                })
                .expect("a const opens no block"),
            )
        })
        .collect()
}

/// The guarded update of `m` and the transition event; `current` is the loaded row.
fn make_move(n: &Names, e: &ServiceEntity, m: &ServiceMove, operation: &str) -> Body {
    let condition = match &m.condition {
        Some(_) => format!("Some({})", condition_const(operation, m)),
        None => "None".to_string(),
    };
    let field = literal(&m.field);
    let mut b = Body::default();
    b.line(format!("let condition = {condition};"))
        .line("let (from, to) = (t.from(), t.to());")
        .line(format!(
            "let m = meta_service::Move {{ field: {field}, from, to, condition }};"
        ))
        .line(format!(
            "meta_service::make_move(&mut *conn, &{}::TABLE, &id, &m).await?;",
            n.store
        ))
        .line("let mut event = WriteEvent::new(WriteKind::Transition, actor);")
        .line(format!(
            "event.entity = Some({});",
            literal(&e.store.object)
        ))
        .line("event.key = Some(meta_service::json(&id));")
        .line(format!("event.operation = Some({});", literal(operation)))
        .line(format!(
            "event.lifecycle = Some({});",
            literal(&m.model_field)
        ))
        .line(format!("event.transition = Some({});", literal(&m.name)))
        .line(format!(
            "event.from = Some(meta_service::state_name(&current.{}));",
            m.ident
        ))
        .line("event.to = Some(meta_service::state_name(&m.to));")
        .line("self.events.on_write(&event, &mut *conn).await?;");
    b
}

/// `r#"..."#` text that holds `text` as written.
fn raw_literal(text: &str) -> String {
    let mut hashes = String::from("#");
    while text.contains(&format!("\"{hashes}")) {
        hashes.push('#');
    }
    format!("r{hashes}\"{text}\"{hashes}")
}

/// Load the row `id` names into `current`: under a row lock for a write.
fn load(n: &Names, lock: bool) -> Body {
    let read = if lock {
        format!(
            "meta_store::get_for_update(&mut *conn, &{}::TABLE, id)",
            n.store
        )
    } else {
        format!("{}::get(&mut *conn, id)", n.store)
    };
    let mut b = Body::default();
    b.line(format!("let current = {read}.await?;"))
        .line(format!(
            "let current: {} = current.ok_or(ServiceError::NotFound)?;",
            n.row
        ));
    b
}

/// `key`, an owned key of `e`, as the `id` the store takes.
fn key_of(e: &ServiceEntity) -> &'static str {
    match &e.store.key {
        Some((_, ty)) if ty == "&str" => "let id = key.as_str();",
        _ => "let id = *key;",
    }
}

/// Load every row the input's key list names into `rows`, each once and in key order, so two
/// requests that share rows lock them in the same order. One that is missing refuses the request.
fn load_each(n: &Names, e: &ServiceEntity, ident: &str, optional: bool, lock: bool) -> Body {
    let owned = match &e.store.key {
        Some((_, ty)) if ty == "&str" => "String",
        Some((_, ty)) => ty.as_str(),
        None => unreachable!("a key list has a target with a key"),
    };
    let flatten = if optional { ".flatten()" } else { "" };
    let mut b = Body::default();
    b.line("// All or nothing: one row that is missing or refused refuses the whole request.")
        .line(format!(
            "let mut keys: Vec<{owned}> = input.{ident}.iter(){flatten}.cloned().collect();"
        ))
        .line("keys.sort_unstable();")
        .line("keys.dedup();")
        .line("let mut rows = Vec::with_capacity(keys.len());")
        .block("for key in &keys {", "}", |b| {
            b.line(key_of(e))
                .append(load(n, lock))
                .line("rows.push(current);");
        });
    b
}

/// Read the row `id` names back into `row`.
fn read_back(n: &Names) -> Body {
    let mut b = Body::default();
    b.line(format!(
        "let row = {}::get(&mut *conn, id).await?;",
        n.store
    ))
    .line("let row = row.ok_or(ServiceError::NotFound)?;");
    b
}

fn write_event(kind: &str, e: &ServiceEntity, row: &str, previous: Option<&str>) -> Body {
    let mut b = Body::default();
    b.line(format!(
        "let mut event = WriteEvent::new(WriteKind::{kind}, actor);"
    ))
    .line(format!(
        "event.entity = Some({});",
        literal(&e.store.object)
    ));
    if let Some(k) = e.store.key_ident.as_deref() {
        b.line(format!("event.key = Some(meta_service::json(&{row}.{k}));"));
    }
    let names = e.row_names.as_ref();
    b.assign("event.row =", format!("Some({});", shown(row, names)));
    if let Some(p) = previous {
        b.assign("event.previous =", format!("Some({});", shown(p, names)));
    }
    b.line("self.events.on_write(&event, &mut *conn).await?;");
    b
}

const CX: &str = "let cx = Cx { conn: &mut *conn, actor };";

/// A lifecycle field named in a patch must name the state the row is in.
fn state_managed(l: &ServiceLifecycle) -> Body {
    let mut b = Body::default();
    b.line("// A lifecycle moves only through its transitions (ADR-0066 §6): naming the state")
        .line("// the row is in is no move.")
        .block(
            format!("if let Some(state) = patch.{}.take() {{", l.ident),
            "}",
            |b| {
                b.block(format!("if state != current.{} {{", l.ident), "}", |b| {
                    b.line("return Err(ServiceError::StateManaged);");
                });
            },
        );
    b
}

/// The `@autoSet` stamps `of`, into `target` (`input` or `patch`).
fn stamps(of: &[&ServiceStamp], target: &str, comment: &str) -> Body {
    let mut b = Body::default();
    if of.is_empty() {
        return b;
    }
    b.line(comment);
    for local in [false, true] {
        if of.iter().any(|t| t.local_time == local) {
            b.line(format!(
                "let {} = meta_service::now({local});",
                if local { "local_now" } else { "now" }
            ));
        }
    }
    for t in of {
        let v = format!("{}.clone()", if t.local_time { "local_now" } else { "now" });
        let (create, patch) = (target == "input", target == "patch");
        let v = match (create && t.create_optional, patch) {
            (true, _) => format!("Some({v})"),
            (_, true) if t.patch_optional => format!("Some(Some({v}))"),
            (_, true) => format!("Some({v})"),
            _ => v,
        };
        b.line(format!("{target}.{} = {v};", t.ident));
    }
    b
}

/// The `use` lines and type aliases at the top of a file.
fn header(w: &mut CodeWriter, service: &[&str], uses: &[String], aliases: &[(String, String)]) {
    w.use_list("meta_service", service);
    for u in uses {
        w.line(format!("use {u};"));
    }
    if !aliases.is_empty() {
        w.blank();
    }
    for (name, path) in aliases {
        w.line(format!("type {name} = {path};"));
    }
}

/// The shipped [`ServiceParts::entity_file`].
pub fn entity_file(s: &ServicePackage, e: &ServiceEntity) -> String {
    let st = &e.store;
    let m = &st.module;
    let stem = &s.stem;
    let n = Names {
        store: "store".to_string(),
        row: "Row".to_string(),
        rules: e.rules_module.clone().map(|r| (r, "rules".to_string())),
    };
    let mut items = Vec::new();
    let mut head = CodeWriter::new();
    let mut service = vec!["Page", "ServiceError"];
    if e.writable() {
        service = vec!["Cx", "Page", "ServiceError", "WriteEvent", "WriteKind"];
    }
    let mut aliases = vec![("Row".to_string(), st.row.clone())];
    if e.writable() {
        aliases.push(("Create".to_string(), st.create.clone()));
        if st.key.is_some() && !st.append_only {
            aliases.push(("Patch".to_string(), st.patch.clone()));
        }
    }
    let mut uses = vec![format!("{} as store", e.store_module)];
    if let Some(r) = &e.rules_module {
        uses.push(format!("{r} as rules"));
    }
    header(&mut head, &service, &uses, &aliases);
    items.push(head.finish().expect("a header opens no block"));
    for c in &e.commands {
        items.extend(condition_items(&c.operation, &[&c.transition]));
    }
    let (default_limit, max_limit_expr) = match s.pagination {
        Some((default, max)) => (format!("{default}"), format!("{max}")),
        None => (
            "meta_service::DEFAULT_LIMIT".to_string(),
            "meta_service::DEFAULT_MAX_LIMIT".to_string(),
        ),
    };
    let non_null: Vec<String> = e.non_null_fields.iter().map(|n| literal(n)).collect();
    let non_null_arg = format!("&[{}]", non_null.join(", "));
    let max_limit = max_limit_expr.clone();
    let page_doc = match s.pagination {
        Some((default, max)) => {
            format!("{default} rows when it names no limit, `limit_too_large` above {max}")
        }
        None => "50 rows when it names no limit, `limit_too_large` above 1000".to_string(),
    };
    items.push(impl_block(s, |w| {
        let mut list = Body::default();
        list.line("let opts = meta_service::ListOpts { with_count, ..Default::default() };");
        if s.guarded {
            list.line(format!("self.list_{m}_page(actor, query, &opts).await"));
        } else {
            list.line(format!("self.list_{m}_page(query, &opts).await"));
        }
        let mut list_params = Vec::new();
        if s.guarded {
            list_params.push("actor: Option<&A>".to_string());
        }
        list_params.extend([
            "query: &meta_store::Query".to_string(),
            "with_count: bool".to_string(),
        ]);
        method(
            w,
            &format!("A page of `{}` rows: the filter, sort and page of `query` ({page_doc}), ordered by the key when it names no sort; with the count of the rows the filter selects when `with_count`.", st.object),
            &format!("list_{m}"),
            &list_params,
            "Page<Row>",
            &list,
        );
        let mut list_page = Body::default();
        list_page.line("let mut c = self.db.read().await?;");
        if let Some(crud) = &e.crud_permissions {
            list_page.append(permission_check(s, Some(&crud.list), None, None, "c"));
        }
        list_page.line(format!(
            "meta_service::list_page(&mut *c, &store::TABLE, query, opts, {default_limit}, {max_limit_expr}, {non_null_arg}).await"
        ));
        let list_page = timed_body(s.timers_on, &st.model_name, "list", list_page);
        let mut page_params = Vec::new();
        if s.guarded {
            page_params.push("actor: Option<&A>".to_string());
        }
        page_params.extend([
            "query: &meta_store::Query".to_string(),
            "opts: &meta_service::ListOpts".to_string(),
        ]);
        method(
            w,
            &format!("A page of `{}` rows with `withCount`, `withMore`, `withNext`/`after`, or CSV export.", st.object),
            &format!("list_{m}_page"),
            &page_params,
            "Page<Row>",
            &list_page,
        );
        let Some((_, key_ty)) = st.key.as_ref() else {
            if e.writable() {
                create(w, s, e, &n);
            }
            return;
        };
        let id = format!("id: {key_ty}");
        let mut get = Body::default();
        get.line("let mut c = self.db.read().await?;");
        if let Some(perm) = e.crud_permissions.as_ref().and_then(|c| c.get.as_ref()) {
            get.append(permission_check(s, Some(perm), None, None, "c"));
        }
        get.line("store::get(&mut *c, id).await?.ok_or(ServiceError::NotFound)");
        let get = timed_body(s.timers_on, &st.model_name, "get", get);
        let mut get_params = Vec::new();
        if s.guarded {
            get_params.push("actor: Option<&A>".to_string());
        }
        get_params.push(id.clone());
        method(
            w,
            &format!("The `{}` row `id` names: `not_found` when there is none.", st.object),
            &format!("get_{m}"),
            &get_params,
            "Row",
            &get,
        );
        for (i, t) in st.traversals.iter().enumerate() {
            let mut b = Body::default();
            b.line("let mut c = self.db.read().await?;");
            if let Some(perm) = e.crud_permissions.as_ref().and_then(|c| c.traversals.get(i)) {
                b.append(permission_check(s, Some(perm), None, None, "c"));
            }
            b.line(format!("let fetch = meta_service::m2m_limit(limit, {max_limit})?;"));
            b.line(format!(
                "let rows = store::{}(&mut *c, id, Some(fetch), offset).await?;",
                t.function
            ));
            b.block(format!("if limit.is_none() && (rows.len() as u64) > {max_limit} {{"), "}", |b| {
                b.line(format!("return Err(ServiceError::LimitTooLarge {{ max: {max_limit} }});"));
            });
            b.line("Ok(rows)");
            let b = timed_body(s.timers_on, &st.model_name, &t.relation, b);
            let mut t_params = Vec::new();
            if s.guarded {
                t_params.push("actor: Option<&A>".to_string());
            }
            t_params.push(id.clone());
            t_params.push("limit: Option<u64>".to_string());
            t_params.push("offset: Option<u64>".to_string());
            method(
                w,
                &format!(
                    "The rows `{}` relates to the `{}` row `id` names, ordered by target primary key ascending and bounded by `api.pagination.maxLimit`.",
                    t.relation, st.object
                ),
                &format!("{}_{m}", t.function),
                &t_params,
                &format!("Vec<{}>", t.target_row),
                &b,
            );
        }
        if !e.writable() {
            return;
        }
        create(w, s, e, &n);
        if st.append_only {
            return;
        }
        let managed: Vec<&ServiceLifecycle> = e.lifecycles.iter().filter(|l| l.patch).collect();
        let updated: Vec<&ServiceStamp> =
            e.stamps.iter().filter(|t| t.on_update && t.patch).collect();
        let variant = e.variant();
        let mut update = Body::default();
        if let Some(perm) = e.crud_permissions.as_ref().and_then(|c| c.update.as_ref()) {
            update.append(permission_check(s, Some(perm), None, None, "conn"));
        }
        update
            .append(load(&n, true))
            .line(CX)
            .line(format!(
                "let before = crate::{stem}Before::Update{variant} {{ patch: &mut patch, current: &current }};"
            ))
            .line("self.hooks.before(before, cx).await?;")
            .append(stamps(&updated, "patch", "// @autoSet: onUpdate, whatever the caller sent (ADR-0045)."))
            .line("meta_service::validated(patch.validate())?;");
        for l in managed {
            update.append(state_managed(l));
        }
        update
            .line("let row = store::update(&mut *conn, id, &patch).await?;")
            .line("let row = row.ok_or(ServiceError::NotFound)?;")
            .line(CX)
            .line(format!(
                "let after = crate::{stem}After::Update{variant} {{ row: &row, previous: &current }};"
            ))
            .line("self.hooks.after(after, cx).await?;")
            .append(write_event("Update", e, "row", Some("current")))
            .line("Ok(row)");
        write_pair(
            w,
            &format!("Update the `{}` row `id` names with `patch`: load it under a row lock (`not_found`), the before hook, validate it, write it, the after hook and the event hook.", st.object),
            &format!("update_{m}"),
            &["actor: Option<&A>".to_string(), id.clone(), "mut patch: Patch".to_string()],
            "Row",
            update,
            s.timers_on.then_some((st.model_name.as_str(), "update")),
        );
        let mut delete = Body::default();
        if let Some(perm) = e.crud_permissions.as_ref().and_then(|c| c.delete.as_ref()) {
            delete.append(permission_check(s, Some(perm), None, None, "conn"));
        }
        delete
            .append(load(&n, true))
            .line(CX)
            .line(format!("let before = crate::{stem}Before::Delete{variant}(&current);"))
            .line("self.hooks.before(before, cx).await?;")
            .line("store::delete(&mut *conn, id).await?;")
            .line(CX)
            .line(format!("let after = crate::{stem}After::Delete{variant}(&current);"))
            .line("self.hooks.after(after, cx).await?;")
            .append(write_event("Delete", e, "current", None))
            .line("Ok(())");
        write_pair(
            w,
            &format!("Delete the `{}` row `id` names: load it under a row lock (`not_found`), the before hook, the delete, the after hook and the event hook.", st.object),
            &format!("delete_{m}"),
            &["actor: Option<&A>".to_string(), id.clone()],
            "()",
            delete,
            s.timers_on.then_some((st.model_name.as_str(), "delete")),
        );
        for c in &e.commands {
            let t = &c.transition;
            let mut b = load(&n, true);
            let row = shown("current", e.row_names.as_ref());
            b.append(permission_check(s, c.permission.as_ref(), Some(row), None, "conn"))
                .line(format!("let t = {};", n.rules_path(&t.path)))
                .block(
                    format!("if !meta_service::in_state(&current.{}, t.from()) {{", t.ident),
                    "}",
                    |b| {
                        b.line("return Err(ServiceError::InvalidTransition);");
                    },
                )
                .append(make_move(&n, e, t, &c.operation))
                .append(read_back(&n))
                .line("Ok(row)");
            write_pair(
                w,
                &format!("The `{}` move of the `{}` row `id` names (ADR-0066 §2), in ADR-0066 §6's order: load it under a row lock (`not_found`), the permission point (`unauthenticated` or `forbidden`), the state (`invalid_transition`), the guarded update (`invalid_transition`, or `transition_condition_failed` when its condition fails), the event hook. Answers the row written.", t.name, st.object),
                &c.function,
                &["actor: Option<&A>".to_string(), id.clone()],
                "Row",
                b,
                s.timers_on.then_some((st.model_name.as_str(), t.name.as_str())),
            );
        }
    }));
    file(BANNER, &items)
}

fn create(w: &mut CodeWriter, s: &ServicePackage, e: &ServiceEntity, n: &Names) {
    let st = &e.store;
    let m = &st.module;
    let stem = &s.stem;
    let variant = e.variant();
    let all: Vec<&ServiceStamp> = e.stamps.iter().collect();
    let mut b = Body::default();
    if let Some(perm) = e.crud_permissions.as_ref().and_then(|c| c.create.as_ref()) {
        b.append(permission_check(s, Some(perm), None, None, "conn"));
    }
    b.line(CX)
        .line(format!(
            "let before = crate::{stem}Before::Create{variant}(&mut input);"
        ))
        .line("self.hooks.before(before, cx).await?;")
        .append(stamps(
            &all,
            "input",
            "// @autoSet: the service stamps these, whatever the caller sent (ADR-0045).",
        ))
        .line("meta_service::validated(input.validate())?;");
    if s.create_initial {
        for l in &e.lifecycles {
            let given = match l.create {
                Presence::Absent => continue,
                Presence::Optional => format!(
                    "input.{}.is_some_and(|s| s != {}::INITIAL)",
                    l.ident,
                    n.rules_path(&l.module)
                ),
                Presence::Required => {
                    format!("input.{} != {}::INITIAL", l.ident, n.rules_path(&l.module))
                }
            };
            b.line(format!(
                "// rules.lifecycle.create is \"initial\": a create starts `{}` in its initial state.",
                l.field
            ))
            .block(format!("if {given} {{"), "}", |b| {
                b.line("return Err(ServiceError::StateManaged);");
            });
        }
    }
    b.line("let row = store::create(&mut *conn, &input).await?;")
        .line(CX)
        .line(format!(
            "let after = crate::{stem}After::Create{variant}(&row);"
        ))
        .line("self.hooks.after(after, cx).await?;")
        .append(write_event("Create", e, "row", None))
        .line("Ok(row)");
    write_pair(
        w,
        &format!(
            "Create a `{}`: the before hook (it may replace the input or refuse), validate it, insert it, the after hook and the event hook. Answers the row written.",
            st.object
        ),
        &format!("create_{m}"),
        &[
            "actor: Option<&A>".to_string(),
            "mut input: Create".to_string(),
        ],
        "Row",
        b,
        s.timers_on.then_some((st.model_name.as_str(), "create")),
    );
}

/// The shipped [`ServiceParts::operations_file`].
pub fn operations_file(s: &ServicePackage) -> String {
    let contract = s.contract.as_deref().unwrap_or_default();
    let mut items = Vec::new();
    let mut head = CodeWriter::new();
    let targets: BTreeSet<usize> = s
        .operations
        .iter()
        .filter_map(|o| o.target.filter(|_| o.loads()))
        .collect();
    let mut uses = vec![format!("{} as contract", contract)];
    for i in &targets {
        let e = &s.entities[*i];
        uses.push(e.store_module.clone());
        if let (Some(r), true) = (
            &e.rules_module,
            s.operations
                .iter()
                .any(|o| o.target == Some(*i) && !o.moves.is_empty()),
        ) {
            uses.push(format!("{r} as {}_rules", e.store.module));
        }
    }
    let any_move = s.operations.iter().any(|o| o.command());
    let service: &[&str] = if any_move {
        &["BodyError", "Cx", "ServiceError", "WriteEvent", "WriteKind"]
    } else {
        &["BodyError", "Cx", "ServiceError"]
    };
    header(&mut head, service, &uses, &[]);
    items.push(head.finish().expect("a header opens no block"));
    items.extend(s.input_validators.iter().cloned());
    for o in &s.operations {
        let moves: Vec<&ServiceMove> = o.moves.iter().collect();
        items.extend(condition_items(&o.names.name, &moves));
    }
    items.push(impl_block(s, |w| {
        for o in &s.operations {
            operation(w, s, o);
        }
    }));
    file(BANNER, &items)
}

fn operation(w: &mut CodeWriter, s: &ServicePackage, o: &ServiceOperation) {
    let target = o.target.map(|i| &s.entities[i]);
    let n = Names {
        store: target.map(|e| e.store.module.clone()).unwrap_or_default(),
        row: target.map(|e| e.store.row.clone()).unwrap_or_default(),
        rules: target.and_then(|e| {
            e.rules_module
                .clone()
                .map(|r| (r, format!("{}_rules", e.store.module)))
        }),
    };
    let mut params = vec!["actor: Option<&A>".to_string()];
    if o.keyed {
        let (_, ty) = target
            .and_then(|e| e.store.key.as_ref())
            .expect("a keyed operation has a key");
        params.push(format!("id: {ty}"));
    }
    if o.has_input {
        let mutable = if o.input_key.is_some() { "mut " } else { "" };
        params.push(format!("{mutable}input: contract::{}Input", o.stem));
    }
    if o.many && !o.command() {
        params.push("query: &meta_store::Query".to_string());
    }
    let mut body = Body::default();
    if !o.command() {
        body.line("let mut c = self.db.read().await?;")
            .line("let conn = &mut *c;");
    }
    if o.keyed {
        body.append(load(&n, o.command()));
    }
    if let Some((ident, optional)) = &o.input_key {
        let key = target
            .and_then(|e| e.store.key_ident.clone())
            .unwrap_or_default();
        let text_key = target
            .and_then(|e| e.store.key.as_ref())
            .is_some_and(|(_, ty)| ty == "&str");
        let clone = if text_key { ".clone()" } else { "" };
        let value = if *optional {
            format!("Some(current.{key}{clone})")
        } else {
            format!("current.{key}{clone}")
        };
        body.line("// The input borrows the key the call names.")
            .line(format!("input.{ident} = {value};"));
    }
    if o.has_input {
        let violations = match &o.input_validator {
            Some(validate) => format!("{validate}(&input)"),
            None => "input.validate()".to_string(),
        };
        body.line(format!("meta_service::validated({violations})?;"));
    }
    let row = || shown("current", target.and_then(|e| e.row_names.as_ref()));
    let input = || shown("input", o.input_names.as_ref());
    body.append(permission_check(
        s,
        o.permission.as_ref(),
        o.keyed.then(row),
        o.has_input.then(input),
        "conn",
    ));
    for m in &o.moves {
        body.line(format!(
            "let move_{} = {};",
            snake(&m.name),
            n.rules_path(&m.path)
        ));
    }
    let state_check = || {
        let mut body = Body::default();
        body.block("let movable = [", "];", |b| {
            for m in &o.moves {
                b.line(format!(
                    "meta_service::in_state(&current.{}, move_{}.from()),",
                    m.ident,
                    snake(&m.name)
                ));
            }
        })
        .block("if !movable.contains(&true) {", "}", |b| {
            b.line("return Err(ServiceError::InvalidTransition);");
        });
        body
    };
    if let (Some((ident, optional)), Some(e)) = (&o.input_key_list, target) {
        body.append(load_each(&n, e, ident, *optional, o.command()));
        if o.permission.is_some() || !o.moves.is_empty() {
            body.block("for current in &rows {", "}", |b| {
                if o.permission.is_some() {
                    b.append(permission_check(
                        s,
                        o.permission.as_ref(),
                        Some(row()),
                        Some(input()),
                        "conn",
                    ));
                }
                if !o.moves.is_empty() {
                    b.append(state_check());
                }
            });
        }
    } else if !o.moves.is_empty() {
        body.append(state_check());
    }
    let mut args = Vec::new();
    if o.has_input {
        args.push("&input");
    }
    if o.keyed {
        args.push("&current");
    } else if o.loads() {
        args.push("&rows");
    }
    if o.many && !o.command() {
        args.push("query");
    }
    args.push("cx");
    let bound = if o.command() && o.output_is_row && o.moves.is_empty() {
        "_outcome"
    } else {
        "outcome"
    };
    body.line(CX)
        .line(format!(
            "let {bound} = self.bodies.{}({}).await;",
            o.function,
            args.join(", ")
        ))
        .line(format!(
            "let {bound} = {bound}.map_err(BodyError::into_service)?;"
        ));
    let name = literal(&o.names.name);
    if o.command() {
        let entity = target.map_or("None".to_string(), |e| {
            format!("Some({})", literal(&e.store.object))
        });
        let command_event = || {
            let mut b = Body::default();
            b.line("let mut event = WriteEvent::new(WriteKind::Command, actor);")
                .line(format!("event.entity = {entity};"));
            if o.keyed {
                b.line("event.key = Some(meta_service::json(&id));");
            } else if o.loads() {
                b.line("event.key = Some(meta_service::json(&keys));");
            }
            b.line(format!("event.operation = Some({name});"))
                .line("self.events.on_write(&event, &mut *conn).await?;");
            b
        };
        let both = o.has_output && !o.output_is_row;
        if o.moves.is_empty() {
            body.append(command_event());
        } else {
            let e = target.expect("a move has a target");
            let on = if both {
                "outcome.transition"
            } else {
                "outcome"
            };
            body.block(format!("match {on} {{"), "}", |b| {
                for m in &o.moves {
                    b.block(
                        format!(
                            "crate::{}Move::{} => {{",
                            o.stem,
                            type_ident(&pascal(&m.name))
                        ),
                        "}",
                        |b| {
                            b.line(format!("let t = move_{};", snake(&m.name)));
                            if o.keyed {
                                b.append(make_move(&n, e, m, &o.names.name));
                                return;
                            }
                            b.block("for (current, key) in rows.iter().zip(&keys) {", "}", |b| {
                                b.line(key_of(e)).append(make_move(&n, e, m, &o.names.name));
                            });
                        },
                    );
                }
                b.block(format!("crate::{}Move::None => {{", o.stem), "}", |b| {
                    b.append(command_event());
                });
            });
        }
        if o.output_is_row {
            body.append(read_back(&n)).line("Ok(row)");
        } else if o.moves.is_empty() {
            // The body's answer is the output (or `()`).
            body.line("Ok(outcome)");
        } else if both {
            body.line("Ok(outcome.output)");
        } else {
            // The body's answer was only the move.
            body.line("Ok(())");
        }
    } else {
        body.line("Ok(outcome)");
    }
    let kind = if o.command() { "command" } else { "query" };
    let doc = format!(
        "`{}` (a {kind}), in ADR-0066 §6's order: {}.",
        o.names.name,
        steps(o).join(", ")
    );
    let ret = answer(s, o);
    let timer = s
        .timers_on
        .then_some((o.owner_key.as_str(), o.names.name.as_str()));
    if o.command() {
        write_pair(w, &doc, &o.function, &params, &ret, body, timer);
    } else {
        let body = timed_body(s.timers_on, &o.owner_key, &o.names.name, body);
        method(
            w,
            &format!("{doc} On a read connection, opening no transaction."),
            &o.function,
            &params,
            &ret,
            &body,
        );
    }
}

fn steps(o: &ServiceOperation) -> Vec<&'static str> {
    let mut s = Vec::new();
    if o.keyed {
        s.push(if o.command() {
            "load the row under a row lock (`not_found`)"
        } else {
            "read the row (`not_found`)"
        });
    }
    if o.has_input {
        s.push("validate the input");
    }
    s.push(if o.permission.is_some() {
        "the permission point (`unauthenticated` or `forbidden`)"
    } else {
        "no permission point (it is `@public`)"
    });
    if o.input_key_list.is_some() {
        s.push(if o.command() {
            "load every row the input's key list names under a row lock (`not_found` for the whole request when one is missing)"
        } else {
            "read every row the input's key list names (`not_found` for the whole request when one is missing)"
        });
        if o.permission.is_some() {
            s.push("the permission point again for each row");
        }
    }
    if !o.moves.is_empty() {
        s.push("the state (`invalid_transition`)");
    }
    s.push("the body");
    if !o.moves.is_empty() {
        s.push("the guarded update");
    }
    if o.command() {
        s.push("the event hook");
    }
    s
}
