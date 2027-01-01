//! The `repository` generator: data access over `sqlx` for every stored entity, one crate per
//! package, on Postgres and SQLite.
//!
//! For the package `acme::shop` it writes:
//!
//! ```text
//! <out>/acme_shop_store/Cargo.toml     the crate (the data-access crate, the model crates it names)
//! <out>/acme_shop_store/src/lib.rs     one `pub mod` per stored entity
//! <out>/acme_shop_store/src/<type>.rs  one entity: its table and its reads and writes
//! <out>/meta_store/                    the data access every store crate uses
//! ```
//!
//! Per stored entity (concrete, backed by a `source.rdb`), the module `<type>` holds:
//!
//! - `TABLE`, the table as data: its physical name and schema, the column of each field and
//!   how it is stored, its key, and for a subtype of a single-table hierarchy its
//!   discriminator;
//! - `list` (a `meta_store::Query`: the nine filter operators by field name, sort and page)
//!   and `count`;
//! - `get`, `update` and `delete` when it has a single key of text or a whole number, and
//!   `create`, unless its store is a view, which is read only;
//! - per lifecycle field (an enum with transitions, ADR-0066), `transition_<field>`: the
//!   guarded update that moves the row to a state only while it is in one of the states the
//!   transition leaves, in one statement, so two writers cannot both win.
//!
//! The types they take and return are the `entity` generator's (`<Name>`, `<Name>Create`,
//! `<Name>Patch`), so this generator runs with `entity`. A row is read into the JSON its
//! model type deserializes from and a body is serialized and bound column by column, which
//! keeps the model crates free of `sqlx`: the store crate is the only one that knows a
//! database is there. The functions take any `meta_store::Conn`: a `PgConnection`, a
//! `SqliteConnection`, or a transaction on either (`&mut *tx`).
//!
//! A served read (a concrete projection or report whose read source is a view) gets the same
//! module, read only: `TABLE`, `list`, `count`, and `get` when it has a single key.
//!
//! A many-to-many relationship of an entity with a key gets `<relation>_of`, the related rows
//! through the junction the core derives ([`derive_m2m_fields`]).
//!
//! Not generated yet: `@storage: flattened` value objects (an entity with one is refused by
//! name).

use std::collections::BTreeSet;

use metaobjects_codegen::emitted::{
    STORE_RS, apply_timers_crate, model_has_text_sort_case, store_rs, store_rs_timed,
};
use metaobjects_codegen::generator::{EmittedFile, GenContext, GenError, Generator};
use metaobjects_codegen::layers::store::{
    AnyRowPlan, ColumnPlan, StoredEntity, TraversalPlan, stored_crates_in,
};
use metaobjects_codegen::names::literal;
use metaobjects_codegen::plan::{CratePlan, Plan, STORE_CRATE, SUPPORT_CRATE, dep_spec};
use metaobjects_codegen::writer::{
    CodeWriter, Manifest, RUSTFMT_TOML, file, fixed, item, list, padded, piece, sibling_dep,
    toml_string,
};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 3;

/// The line every generated Rust file starts with.
pub const BANNER: &str = concat!(
    "// ",
    metaobjects_codegen::emitted::generated_header!("repository")
);

const MANIFEST_BANNER: &str = metaobjects_codegen::emitted::generated_header!("repository");

/// The `sqlx` the store crates are written for.
const SQLX: &str = r#"{ version = "0.8", default-features = false, features = ["runtime-tokio", "chrono", "json"] }"#;

/// The const of the view an entity reads its rows from, beside its `TABLE`.
const READ_VIEW: &str = "READ_VIEW";

/// The repository generator.
#[derive(Debug, Clone, Copy, Default)]
pub struct RepositoryGenerator;

impl Generator for RepositoryGenerator {
    fn name(&self) -> &str {
        "repository"
    }

    fn identity(&self) -> String {
        format!("repository:{FORMAT}")
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        self.render(ctx)
    }
}

impl RepositoryParts for RepositoryGenerator {}

/// The pieces of the repository generator's output, one method each (ADR-0063 item 7). Each
/// default is the shipped piece: implement this for a generator of your own, override the
/// piece you want changed, and have its [`Generator::generate`] return `self.render(ctx)`
/// (the [`crate::entity::EntityParts`] example shows the shape). An override can call the
/// shipped piece, a public function of this module with the same name. Not a stability
/// contract: the methods may change in a minor release, and the CHANGELOG says when.
pub trait RepositoryParts {
    /// Every file: one store crate per package with a stored entity, and the shared
    /// data-access crate.
    fn render(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        render(self, ctx)
    }

    /// The shared data-access crate's files.
    fn store_crate(&self) -> Vec<EmittedFile> {
        store_crate()
    }

    /// A store crate's `Cargo.toml`, with a dependency on each model crate it names.
    fn manifest(&self, name: &str, c: &CratePlan, deps: &BTreeSet<String>) -> String {
        cargo_toml(name, c, deps)
    }

    /// A store crate's `src/lib.rs`: a module per stored entity.
    fn lib_file(&self, package: &str, modules: &[String]) -> String {
        lib_file(package, modules)
    }

    /// One stored entity's file: its table, then its reads and writes.
    fn entity_file(&self, e: &StoredEntity) -> Result<String, GenError> {
        entity_file(e)
    }
}

/// The shipped [`RepositoryParts::render`], through `parts`.
pub fn render<P: RepositoryParts + ?Sized>(
    parts: &P,
    ctx: &GenContext<'_>,
) -> Result<Vec<EmittedFile>, GenError> {
    let plan = Plan::of(ctx)?;
    let mut files = Vec::new();
    for sc in stored_crates_in(ctx, &plan)? {
        for e in &sc.entities {
            files.push(
                EmittedFile::new(
                    format!("{}/src/{}.rs", sc.name, e.module),
                    parts.entity_file(e)?,
                )
                .from_node(ctx.tree.resolution_key(e.node)),
            );
        }
        let mut modules: Vec<String> = sc.entities.iter().map(|e| e.module.clone()).collect();
        modules.sort();
        let c = &plan.crates[&sc.model];
        files.push(EmittedFile::new(
            format!("{}/Cargo.toml", sc.name),
            parts.manifest(&sc.name, c, &sc.deps),
        ));
        files.push(EmittedFile::new(
            format!("{}/rustfmt.toml", sc.name),
            RUSTFMT_TOML.to_string(),
        ));
        files.push(EmittedFile::new(
            format!("{}/src/lib.rs", sc.name),
            parts.lib_file(&c.package, &modules),
        ));
    }
    if !files.is_empty() {
        let mut crate_files = parts.store_crate();
        if model_has_text_sort_case(ctx.tree, ctx.root) {
            for f in &mut crate_files {
                if f.path == format!("{STORE_CRATE}/src/lib.rs") {
                    f.content = fixed(BANNER, &store_rs(true));
                }
            }
        }
        if ctx.collection.config.timers_generate() {
            apply_timers_crate(&mut crate_files, STORE_CRATE, store_rs_timed);
        }
        files.extend(crate_files);
    }
    Ok(files)
}

/// The shipped [`RepositoryParts::store_crate`]: `meta_store`, the data access every store
/// crate uses. It is generated, so the output depends on nothing from MetaObjects.
pub fn store_crate() -> Vec<EmittedFile> {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, STORE_CRATE);
    m.entry(
        "description",
        &toml_string("Data access over sqlx for the generated MetaObjects store crates."),
    );
    m.blank().table("features");
    m.entry("default", r#"["postgres", "sqlite"]"#);
    m.entry("postgres", r#"["sqlx/postgres"]"#);
    m.entry("sqlite", r#"["sqlx/sqlite"]"#);
    m.blank().table("dependencies");
    m.entry(SUPPORT_CRATE, &sibling_dep(SUPPORT_CRATE));
    m.entry(
        "chrono",
        r#"{ version = "0.4", default-features = false, features = ["std"] }"#,
    );
    m.entry("serde", &toml_string("1"));
    m.entry("serde_json", &toml_string("1"));
    m.entry("sqlx", SQLX);
    let file = |name: &str, text: String| EmittedFile::new(format!("{STORE_CRATE}/{name}"), text);
    vec![
        file("Cargo.toml", m.finish()),
        file("rustfmt.toml", RUSTFMT_TOML.to_string()),
        file("src/lib.rs", fixed(BANNER, STORE_RS)),
    ]
}

// ---- one store crate -----------------------------------------------------------------------

/// The shipped [`RepositoryParts::manifest`].
pub fn cargo_toml(name: &str, c: &CratePlan, deps: &BTreeSet<String>) -> String {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, name);
    let package = if c.package.is_empty() {
        "the model's"
    } else {
        c.package.as_str()
    };
    m.entry(
        "description",
        &toml_string(&format!(
            "Data access for the stored entities of the MetaObjects package {package}."
        )),
    );
    m.blank().table("dependencies");
    m.entry(STORE_CRATE, &sibling_dep(STORE_CRATE));
    for dep in deps {
        m.entry(dep, &dep_spec(&c.external_deps, dep));
    }
    m.finish()
}

/// The shipped [`RepositoryParts::lib_file`].
pub fn lib_file(package: &str, modules: &[String]) -> String {
    let mut w = CodeWriter::new();
    w.line(BANNER).blank();
    if package.is_empty() {
        w.line("//! Data access for the stored entities of the MetaObjects model that declares no package.");
    } else {
        w.line(format!(
            "//! Data access for the stored entities of the MetaObjects package `{package}`."
        ));
    }
    w.line("//!");
    w.line("//! One module per entity: its `TABLE` and its reads and writes, over any `meta_store::Conn`.");
    w.blank();
    for module in modules {
        w.line(format!("pub mod {module};"));
    }
    w.finish().expect("a lib.rs opens no block")
}

// ---- one entity ------------------------------------------------------------------------------

fn wrap(e: metaobjects_codegen::writer::WriterError) -> GenError {
    GenError::new(e.code, e.message)
}

const CONN: &str = "C: Conn + ?Sized";

/// `pub async fn <name><C>(c: &mut C, <params>) -> Result<<ret>, StoreError> { <body> }`.
fn function(w: &mut CodeWriter, doc: &str, name: &str, params: &[String], ret: &str, body: &str) {
    w.blank();
    w.prose(doc);
    let mut all = vec!["c: &mut C".to_string()];
    all.extend(params.iter().cloned());
    let head = piece![
        format!("pub async fn {name}<{CONN}>"),
        list("(", all, ")"),
        format!(" -> Result<{ret}, StoreError> {{")
    ];
    w.block(head, |w| {
        w.line(body);
    });
}

fn opt(v: &Option<String>) -> String {
    v.as_ref()
        .map_or("None".to_string(), |s| format!("Some({})", literal(s)))
}

/// `Column::new(...)` (or its list or typed form) for one column.
fn column_piece(c: &ColumnPlan) -> metaobjects_codegen::writer::Piece {
    let mut args = vec![literal(&c.field), literal(&c.column), c.kind.clone()];
    let ctor = match (&c.stored_as, c.array) {
        (None, false) => "new",
        (None, true) => "list",
        (Some(ty), array) => {
            args.push(literal(ty));
            if array { "typed_list" } else { "typed" }
        }
    };
    piece![format!("Column::{ctor}"), list("(", args, ")")]
}

/// The junction const of one many-to-many relationship.
fn through_item(w: &mut CodeWriter, t: &TraversalPlan) {
    let (ty, source, target) = if t.is_composite() {
        let side = |pairs: &[(ColumnPlan, String)]| -> Vec<metaobjects_codegen::writer::Piece> {
            pairs
                .iter()
                .map(|(c, f)| format!("({}, {})", literal(&c.column), literal(f)).into())
                .collect()
        };
        (
            "CompositeThrough",
            piece!["source: ", list("&[", side(&t.source_key), "]")],
            piece!["target: ", list("&[", side(&t.target_key), "]")],
        )
    } else {
        (
            "Through",
            piece!["source: ", column_piece(&t.source)],
            piece!["target: ", column_piece(&t.target)],
        )
    };
    let fields: Vec<metaobjects_codegen::writer::Piece> = vec![
        format!("schema: {}", opt(&t.schema)).into(),
        format!("name: {}", literal(&t.table)).into(),
        source,
        target,
        format!("symmetric: {}", t.symmetric).into(),
    ];
    w.prose(&format!(
        "The junction of `{}`: `{}` rows, stored in `{}`.",
        t.relation, t.junction, t.table
    ));
    w.line(piece![
        format!("pub const {}: {ty} = ", t.constant),
        padded(&format!("{ty} {{"), fields, "};")
    ]);
}

fn table_item(w: &mut CodeWriter, e: &StoredEntity) {
    // A read view's columns are the table's and then the derived ones.
    for c in e.read.as_ref().map_or(&e.columns, |v| &v.columns) {
        if let Some((name, ty, pairs)) = &c.map {
            w.prose(&format!("What `{}` stores for each member.", c.field));
            w.assign(
                &format!("const {name}: {ty} ="),
                list("&[", pairs.clone(), "];"),
            );
            w.blank();
        }
    }
    let discriminator = e
        .discriminator
        .as_ref()
        .map_or("None".to_string(), |(f, v)| {
            format!("Some(({}, {}))", literal(f), literal(v))
        });
    let identity = |fields: &[String]| -> Vec<metaobjects_codegen::writer::Piece> {
        fields.iter().map(|f| literal(f).into()).collect()
    };
    let table = |schema: &Option<String>,
                 name: &str,
                 columns: &[ColumnPlan],
                 writable: bool,
                 read: &str|
     -> Vec<metaobjects_codegen::writer::Piece> {
        let columns: Vec<metaobjects_codegen::writer::Piece> =
            columns.iter().map(column_piece).collect();
        let mut fields: Vec<metaobjects_codegen::writer::Piece> =
            vec![format!("object: {}", literal(&e.object)).into()];
        if e.timers_on {
            fields.push(format!("model_name: {}", literal(&e.model_name)).into());
        }
        fields.extend([
            format!("schema: {}", opt(schema)).into(),
            format!("name: {}", literal(name)).into(),
            format!("key: {}", opt(&e.key_field)).into(),
            piece!["identity: ", list("&[", identity(&e.identity), "]")],
            piece!["columns: ", list("&[", columns, "]")],
            format!("writable: {writable}").into(),
            format!("discriminator: {discriminator}").into(),
            format!("read: {read}").into(),
        ]);
        fields
    };
    let place = |schema: &Option<String>, name: &str| match schema {
        Some(schema) => format!("`{schema}.{name}`"),
        None => format!("`{name}`"),
    };
    let read = match &e.read {
        Some(v) => {
            w.prose(&format!(
                "Where `{}` rows are read from, with what they derive: {}.",
                e.object,
                place(&v.schema, &v.table)
            ));
            w.line(piece![
                format!("pub const {READ_VIEW}: Table = "),
                padded(
                    "Table {",
                    table(&v.schema, &v.table, &v.columns, false, "None"),
                    "};"
                )
            ]);
            w.blank();
            format!("Some(&{READ_VIEW})")
        }
        None => "None".to_string(),
    };
    if let Some(shared) = &e.shared_table {
        w.prose(&format!(
            "Where `{}` rows are stored: {}, the table of the entity it extends.",
            e.object,
            place(&e.schema, &e.table)
        ));
        // Not a `padded` list: the base of a struct update takes no comma after it.
        w.block_with("pub const TABLE: Table = Table {", "};", |w| {
            w.line(format!("object: {},", literal(&e.object)));
            if e.timers_on {
                w.line(format!("model_name: {},", literal(&e.model_name)));
            }
            w.line(format!("read: {read},"));
            w.line(format!("..{shared}"));
        });
        return;
    }
    w.prose(&format!(
        "Where `{}` rows are stored: {}.",
        e.object,
        place(&e.schema, &e.table)
    ));
    w.line(piece![
        "pub const TABLE: Table = ",
        padded(
            "Table {",
            table(&e.schema, &e.table, &e.columns, !e.read_only, &read),
            "};"
        )
    ]);
}

/// The row of any kind of a single-table hierarchy, read by its discriminator.
fn any_row_item(w: &mut CodeWriter, e: &StoredEntity, any: &AnyRowPlan) {
    // The base's own row, for a discriminator value no subtype claims.
    let base = e.row.rsplit("::").next().unwrap_or(&e.row);
    let name = &any.name;
    w.prose(&format!(
        "A `{}` row with the members of its own kind, which `{}` names.",
        e.object, any.field
    ));
    w.line("#[derive(Debug, Clone, PartialEq)]");
    w.line("#[allow(clippy::large_enum_variant)]");
    w.block(format!("pub enum {name} {{"), |w| {
        for k in &any.kinds {
            w.line(format!("{}({}),", k.variant, k.row));
        }
        w.line("/// A row of no kind the model declares.");
        w.line(format!("{base}({}),", e.row));
    });
    w.blank();
    w.block(format!("impl serde::Serialize for {name} {{"), |w| {
        w.block(
            "fn serialize<S: serde::Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {",
            |w| {
                w.block("match self {", |w| {
                    for variant in any.kinds.iter().map(|k| k.variant.as_str()).chain([base]) {
                        w.line(format!("Self::{variant}(row) => row.serialize(to),"));
                    }
                });
            },
        );
    });
    w.blank();
    w.block(
        format!("impl<'de> serde::Deserialize<'de> for {name} {{"),
        |w| {
            w.block(
                "fn deserialize<D: serde::Deserializer<'de>>(from: D) -> Result<Self, D::Error> {",
                |w| {
                    w.line("let row = serde_json::Value::deserialize(from)?;");
                    w.line(format!(
                        "let kind = row.get({}).and_then(serde_json::Value::as_str);",
                        literal(&any.field)
                    ));
                    w.block_with("let row = match kind {", "};", |w| {
                        for k in &any.kinds {
                            w.line(format!(
                                "Some({}) => serde_json::from_value(row).map(Self::{}),",
                                literal(&k.value),
                                k.variant
                            ));
                        }
                        w.line(format!(
                            "_ => serde_json::from_value(row).map(Self::{base}),"
                        ));
                    });
                    w.line("row.map_err(serde::de::Error::custom)");
                },
            );
        },
    );
}

/// The shipped [`RepositoryParts::entity_file`].
pub fn entity_file(e: &StoredEntity) -> Result<String, GenError> {
    let mut items = Vec::new();
    let mut names = vec![
        "Conn",
        "Query",
        "Filter",
        "StoreError",
        "Table",
        "Column",
        "Kind",
    ];
    if e.traversals.iter().any(|t| !t.is_composite()) {
        names.push("Through");
    }
    if e.traversals.iter().any(TraversalPlan::is_composite) {
        names.push("CompositeThrough");
    }
    names.sort_unstable();
    if e.any_row.is_some() {
        names.extend(["serde", "serde_json"]);
    }
    items.push(
        item(|w| {
            w.use_list("meta_store", &names);
        })
        .map_err(wrap)?,
    );
    items.push(item(|w| table_item(w, e)).map_err(wrap)?);
    if let Some(any) = &e.any_row {
        items.push(item(|w| any_row_item(w, e, any)).map_err(wrap)?);
    }
    for t in &e.traversals {
        items.push(item(|w| through_item(w, t)).map_err(wrap)?);
    }
    let row = &e.row;
    let body = item(|w| {
        w.prose(&format!("The `{}` rows the query selects, in its order and page.", e.object));
        let head = piece![
            format!("pub async fn list<{CONN}>"),
            list("(", ["c: &mut C".to_string(), "query: &Query".to_string()], ")"),
            format!(" -> Result<Vec<{row}>, StoreError> {{")
        ];
        w.block(head, |w| {
            w.line("meta_store::list(c, &TABLE, query).await");
        });
        function(
            w,
            "How many rows the filter selects.",
            "count",
            &["filter: Option<&Filter>".to_string()],
            "u64",
            "meta_store::count(c, &TABLE, filter).await",
        );
        if let Some(any) = &e.any_row {
            function(
                w,
                &format!("[`list`], each row with the members of its own kind of `{}`.", e.object),
                "list_any",
                &["query: &Query".to_string()],
                &format!("Vec<{}>", any.name),
                "meta_store::list(c, &TABLE, query).await",
            );
        }
        if let Some((key, ty)) = &e.key {
            function(
                w,
                &format!("The row whose `{key}` is `id`, or `None`."),
                "get",
                &[format!("id: {ty}")],
                &format!("Option<{row}>"),
                "meta_store::get(c, &TABLE, id).await",
            );
            if let Some(any) = &e.any_row {
                function(
                    w,
                    &format!("[`get`], with the members of the row's own kind of `{}`.", e.object),
                    "get_any",
                    &[format!("id: {ty}")],
                    &format!("Option<{}>", any.name),
                    "meta_store::get(c, &TABLE, id).await",
                );
            }
            for t in &e.traversals {
                let call = if t.is_composite() {
                    format!("related_composite(c, &{}, &TABLE", t.target_table)
                } else if e.discriminator.is_some() {
                    format!("related_from(c, &{}, &TABLE", t.target_table)
                } else {
                    format!("related(c, &{}", t.target_table)
                };
                function(
                    w,
                    &format!(
                        "The rows `{}` relates to the row whose `{key}` is `id`, ordered by target primary key ascending.",
                        t.relation
                    ),
                    &t.function,
                    &[
                        format!("id: {ty}"),
                        "limit: Option<u64>".to_string(),
                        "offset: Option<u64>".to_string(),
                    ],
                    &format!("Vec<{}>", t.store_row),
                    &format!(
                        "meta_store::{call}, &{}, id, limit, offset).await",
                        t.constant
                    ),
                );
            }
        }
        if !e.read_only {
            function(
                w,
                "Inserts the row and reads it back as stored, with what the database filled in.",
                "create",
                &[format!("body: &{}", e.create)],
                row,
                "meta_store::create(c, &TABLE, body).await",
            );
            if !e.append_only
                && let Some((key, ty)) = &e.key
            {
                function(
                    w,
                    &format!(
                        "Sets the members the patch carries on the row whose `{key}` is `id` and reads it back; `None` when there is no such row."
                    ),
                    "update",
                    &[format!("id: {ty}"), format!("patch: &{}", e.patch)],
                    &format!("Option<{row}>"),
                    "meta_store::update(c, &TABLE, id, patch).await",
                );
                function(
                    w,
                    &format!("Deletes the row whose `{key}` is `id`; `false` when there was none."),
                    "delete",
                    &[format!("id: {ty}")],
                    "bool",
                    "meta_store::delete(c, &TABLE, id).await",
                );
                for l in &e.lifecycles {
                    function(
                        w,
                        &format!(
                            "The guarded update of the lifecycle `{}`: moves the row whose `{key}` is `id` to `to` only while its state is one of `from`, in one statement. `false` when no row matched: it is gone, or another writer moved it first.",
                            l.field
                        ),
                        &l.function,
                        &[
                            format!("id: {ty}"),
                            format!("from: &[{}]", l.state_type),
                            format!("to: {}", l.state_type),
                        ],
                        "bool",
                        &format!("meta_store::transition(c, &TABLE, id, {}, from, &to, None).await", literal(&l.field)),
                    );
                }
            }
        }
    })
    .map_err(wrap)?;
    items.push(body);
    Ok(file(BANNER, &items))
}
