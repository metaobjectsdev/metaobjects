//! The `service-routes` generator: a REST transport over the service layer (ADR-0067 layer 5),
//! one crate per package, written for `axum`.
//!
//! For the package `acme::purchasing` it writes:
//!
//! ```text
//! <out>/acme_purchasing_http/Cargo.toml        the crate
//! <out>/acme_purchasing_http/src/lib.rs        router(): every route of the package
//! <out>/acme_purchasing_http/src/<type>.rs     one entity's list and body rules
//! <out>/meta_http/                             the REST mechanics every one shares
//! ```
//!
//! `router(service, actor)` answers the shared REST contract
//! (`docs/features/api-contract.md`) at the paths the model serves, to be mounted under the
//! API root (`Router::new().nest("/api", acme_purchasing_http::router(service, actor))`). Each
//! route parses its request, calls one operation of the service and sends what it answered: it
//! holds no rules, which are the service's. Per served entity: `GET <path>` (the list, with the
//! REST standard's filter, `search`, sort, page and `withCount`), `GET <path>/{id}`,
//! `POST <path>` (201), `PATCH` and `PUT <path>/{id}`, `DELETE <path>/{id}` (204), and
//! `GET <path>/{id}/<relation>` per many-to-many relationship. A view-backed entity answers
//! its write verbs `405`. Per derived command `POST <path>/{id}/<transition>`; per declared
//! operation its `binding.rest` (`@method`, `@path`), else `GET` for a query and `POST` for a
//! command at `<path>/{id}/<operation>` when it is keyed, `<path>/<operation>` when not.
//!
//! `actor` is a `meta_http::ActorSource<A>`: the app's own reading of who a request runs for,
//! handed to the service untouched. `()` reads no one.
//!
//! It calls the `service` generator's crates, so it runs with that generator and the four it
//! builds on.

use std::collections::BTreeSet;

use metaobjects::config::UnknownFieldsMode;
use metaobjects::node::{NodeId, Tree};
use metaobjects::rules_names::OperationKind;
use metaobjects::validate::rules::route_shape;
use metaobjects::validate::util::ObjectIndex;
use metaobjects_codegen::emitted::{
    HTTP_RS, apply_timers_crate, declared_entity_text_sort_cases, http_rs, http_rs_timed,
    http_rs_timers_endpoint, is_text_sort_field, list_query_rs, model_has_text_sort_case,
};
use metaobjects_codegen::generator::{
    ERR_NAME_COLLISION, EmittedFile, GenContext, GenError, Generator,
};
use metaobjects_codegen::layers::service::{
    SERVICE_CRATE, ServiceEntity, ServiceOperation, ServicePackage, service_packages_in,
};
use metaobjects_codegen::names::literal;
use metaobjects_codegen::plan::{
    FieldPlan, Kind, Plan, Presence, STORE_CRATE, SUPPORT_CRATE, StructPlan, hierarchy_base,
    hierarchy_credential_names, hierarchy_field_names,
};
use metaobjects_codegen::sent_secrets::{hidden, refuse};
use metaobjects_codegen::writer::{
    CodeWriter, Manifest, RUSTFMT_TOML, file, fixed, item, list, padded, piece, sibling_dep,
    toml_string,
};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 7;

/// The line every generated Rust file starts with.
pub const BANNER: &str = concat!(
    "// ",
    metaobjects_codegen::emitted::generated_header!("service-routes")
);

const MANIFEST_BANNER: &str = metaobjects_codegen::emitted::generated_header!("service-routes");

pub use metaobjects_codegen::plan::{HTTP_CRATE, HTTP_SUFFIX};

const ATTR_VALUES: &str = "values";
const ATTR_SORT_ORDER: &str = "sortableDefaultOrder";
const ATTR_FORM_EXCLUDE: &str = "formExclude";
const ATTR_METHOD: &str = "method";
const ATTR_PATH: &str = "path";
const ATTR_OUTPUT_REF: &str = "outputRef";
const TYPE_BINDING: &str = "binding";
const SUBTYPE_REST: &str = "rest";
const ORDER_DESC: &str = "desc";

/// The `axum` the transport crates are written for.
const AXUM: &str = r#"{ version = "0.8", default-features = false, features = ["json", "query"] }"#;

/// The `sqlx` `meta_http` reads a constraint's kind from.
const SQLX: &str = r#"{ version = "0.8", default-features = false }"#;

/// The service-routes generator.
#[derive(Debug, Clone, Copy, Default)]
pub struct ServiceRoutesGenerator;

impl Generator for ServiceRoutesGenerator {
    fn name(&self) -> &str {
        "service-routes"
    }

    fn identity(&self) -> String {
        format!("service-routes:{FORMAT}")
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        self.render(ctx)
    }
}

impl ServiceRoutesParts for ServiceRoutesGenerator {}

/// The pieces of the service-routes generator's output, one method each (ADR-0063 item 7).
/// Each default is the shipped piece: implement this for a generator of your own, override the
/// piece you want changed, and have its [`Generator::generate`] return `self.render(ctx)`. Not
/// a stability contract: the methods may change in a minor release, and the CHANGELOG says
/// when.
pub trait ServiceRoutesParts {
    /// Every file: one transport crate per package with a service, and the shared crate.
    fn render(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        render(self, ctx)
    }

    /// The shared crate's files.
    fn http_crate(&self) -> Vec<EmittedFile> {
        http_crate()
    }

    /// A transport crate's `Cargo.toml`.
    fn manifest(&self, r: &RoutesPackage) -> String {
        cargo_toml(r)
    }

    /// A transport crate's `src/lib.rs`: `router()`.
    fn lib_file(&self, r: &RoutesPackage) -> String {
        lib_file(r)
    }

    /// One entity's list and body rules.
    fn entity_file(&self, r: &RoutesPackage, e: &RoutesEntity) -> String {
        entity_file(r, e)
    }
}

// ---- the walk --------------------------------------------------------------------------------

/// One filterable field of a list route.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilterRulePlan {
    pub field: String,
    pub ops: Vec<&'static str>,
    /// The `meta_http::Kind` its operand is read as: `Text`, `Integer`, ...
    pub kind: &'static str,
    /// The members of an enum.
    pub values: Option<Vec<String>>,
}

/// What one entity's list route accepts: the rules `meta_http::ListSpec` holds.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ListSpecPlan {
    pub filters: Vec<FilterRulePlan>,
    /// Each sortable field and whether a sort that names no order is descending.
    pub sorts: Vec<(String, bool)>,
    /// Allowed `@textSortCase` modes for each sortable field (aligned with `sorts`).
    pub sort_text_cases: Vec<Vec<&'static str>>,
    /// Every field a client reads.
    pub fields: Vec<String>,
}

/// What a create or an update body may carry: the rules `meta_http::BodySpec` holds.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BodySpecPlan {
    pub declared: Vec<String>,
    pub create: Vec<String>,
    pub create_required: Vec<String>,
    pub update: Vec<String>,
    pub update_not_null: Vec<String>,
    pub reject_unknown: bool,
}

/// One column in an entity's CSV export.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsvColumnPlan {
    pub name: String,
    pub guard: bool,
}

/// One served entity.
pub struct RoutesEntity {
    /// Its index in the service package's entities.
    pub index: usize,
    /// The path under the API root, without a leading slash.
    pub path: String,
    pub list: ListSpecPlan,
    pub body: BodySpecPlan,
    /// Columns written by `?format=csv` (from `layout.dataGrid @columns` else all non-credential fields).
    pub export_columns: Vec<CsvColumnPlan>,
    /// The wire names of its credentials, which no response carries.
    pub secret: Vec<String>,
    /// The credentials of each traversal's target, in the store's traversal order.
    pub traversal_secrets: Vec<Vec<String>>,
}

/// One declared operation's route.
pub struct RoutesOperation {
    /// The wire names its answer leaves out: the credentials of the entity or projection it returns.
    pub secret: Vec<String>,
    /// Its index in the service package's operations.
    pub index: usize,
    /// `get`, `post`, `put`, `patch` or `delete`.
    pub method: String,
    /// The path under the API root, without a leading slash, in `axum`'s `{param}` syntax.
    pub path: String,
}

/// One package's transport crate.
pub struct RoutesPackage {
    pub service: ServicePackage,
    /// `acme_purchasing_http`.
    pub name: String,
    pub entities: Vec<RoutesEntity>,
    pub operations: Vec<RoutesOperation>,
    /// True when the model declares `@textSortCase` on any `layout.dataGrid`.
    pub has_text_sort_case: bool,
}

/// The `meta_http::Kind` a field's filter operand is read as.
fn kind_of(f: &FieldPlan) -> &'static str {
    match f.kind {
        Kind::Int | Kind::Long | Kind::Currency => "Integer",
        Kind::Double | Kind::Float => "Number",
        Kind::Boolean => "Boolean",
        Kind::Date => "Date",
        Kind::Time => "Time",
        Kind::Timestamp if f.local_time => "LocalTimestamp",
        Kind::Timestamp => "Instant",
        Kind::Uuid => "Uuid",
        Kind::Decimal => "Decimal",
        Kind::Duration => "Duration",
        _ => "Text",
    }
}

fn strings(tree: &Tree, node: NodeId, attr: &str) -> Option<Vec<String>> {
    // ADR-0039: resolving. A field may take its members from the enum it extends.
    let values = tree.attr(node, attr)?.as_array()?;
    Some(
        values
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect(),
    )
}

fn flag(tree: &Tree, node: NodeId, attr: &str) -> bool {
    tree.attr(node, attr).and_then(|v| v.as_bool()) == Some(true)
}

/// The list rules of an entity's fields: its filter allowlist (each field's operator band),
/// its sort allowlist and the fields a client reads.
pub fn list_spec(tree: &Tree, fields: &[FieldPlan]) -> ListSpecPlan {
    list_spec_for_entity(tree, None, fields)
}

/// [`list_spec`] for a specific entity node, populating `sort_text_cases` from its
/// `layout.dataGrid @textSortCase` declarations.
pub fn list_spec_for_entity(
    tree: &Tree,
    obj: Option<NodeId>,
    fields: &[FieldPlan],
) -> ListSpecPlan {
    let plain = |f: &&FieldPlan| !f.array && !matches!(f.kind, Kind::Object | Kind::Map);
    let entity_modes = obj
        .map(|id| declared_entity_text_sort_cases(tree, id))
        .unwrap_or_default();
    let sortable: Vec<&FieldPlan> = fields.iter().filter(plain).filter(|f| f.sortable).collect();
    let sorts = sortable
        .iter()
        .map(|f| {
            let order = tree.attr(f.node, ATTR_SORT_ORDER).and_then(|v| v.as_str());
            (f.wire.clone(), order == Some(ORDER_DESC))
        })
        .collect();
    let sort_text_cases = sortable
        .iter()
        .map(|f| {
            if !entity_modes.is_empty() && is_text_sort_field(tree, f) {
                entity_modes.clone()
            } else {
                Vec::new()
            }
        })
        .collect();
    ListSpecPlan {
        filters: fields
            .iter()
            .filter(plain)
            .filter(|f| !f.filter_ops.is_empty())
            .map(|f| FilterRulePlan {
                field: f.wire.clone(),
                ops: f.filter_ops.clone(),
                kind: kind_of(f),
                values: (f.kind == Kind::Enum)
                    .then(|| strings(tree, f.node, ATTR_VALUES))
                    .flatten(),
            })
            .collect(),
        sorts,
        sort_text_cases,
        fields: fields
            .iter()
            .filter(|f| !f.credential)
            .map(|f| f.wire.clone())
            .collect(),
    }
}

/// The body rules of an entity's fields. A key the client may not set (a generated key, a
/// read-only or derived field, a credential, `@formExclude`, a write-once field on update) is
/// declared, so it is dropped rather than refused.
pub fn body_spec(tree: &Tree, fields: &[FieldPlan], reject_unknown: bool) -> BodySpecPlan {
    let settable = |f: &FieldPlan| !f.credential && !flag(tree, f.node, ATTR_FORM_EXCLUDE);
    let names = |keep: &dyn Fn(&FieldPlan) -> bool| -> Vec<String> {
        fields
            .iter()
            .filter(|f| keep(f))
            .map(|f| f.wire.clone())
            .collect()
    };
    let create = |f: &FieldPlan| settable(f) && f.create != Presence::Absent;
    let update = |f: &FieldPlan| settable(f) && f.patch;
    BodySpecPlan {
        declared: names(&|_| true),
        create: names(&create),
        create_required: names(&|f| create(f) && f.create == Presence::Required),
        update: names(&update),
        update_not_null: names(&|f| update(f) && f.patch_not_null),
        reject_unknown,
    }
}

/// The wire names of the credentials among `fields`.
pub fn secret(fields: &[FieldPlan]) -> Vec<String> {
    fields
        .iter()
        .filter(|f| f.credential)
        .map(|f| f.wire.clone())
        .collect()
}

/// The wire names a response of `s` leaves out: its own credentials and, as a row read through
/// the base of a single-table hierarchy carries its own kind's members, every credential of that
/// hierarchy.
fn row_secret(tree: &Tree, root: NodeId, s: &StructPlan) -> Vec<String> {
    let mut names = secret(&s.fields);
    if hierarchy_base(tree, s.node) == Some(s.node) {
        for name in hierarchy_credential_names(tree, root, s.node) {
            if !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names
}

/// Single source of truth for an entity's CSV export columns: `layout.dataGrid @columns` when
/// present and non-empty, else every field in declaration order; never includes credentials.
/// A later pull request adds the object's `list` view group here.
pub fn list_export_columns(tree: &Tree, obj: NodeId, fields: &[FieldPlan]) -> Vec<CsvColumnPlan> {
    let guard_of = |f: &FieldPlan| matches!(f.kind, Kind::String | Kind::Enum | Kind::Uri);
    let visible: Vec<&FieldPlan> = fields.iter().filter(|f| !f.credential).collect();
    if let Some(grid) = tree
        .children(obj)
        .iter()
        .copied()
        .find(|&c| tree.node(c).type_name == "layout" && tree.node(c).sub_type == "dataGrid")
        && let Some(cols) = strings(tree, grid, "columns")
    {
        let mut picked = Vec::new();
        let mut seen = BTreeSet::new();
        for col in cols {
            if !seen.insert(col.clone()) {
                continue;
            }
            if let Some(f) = visible.iter().find(|f| f.wire == col) {
                picked.push(CsvColumnPlan {
                    name: f.wire.clone(),
                    guard: guard_of(f),
                });
            }
        }
        if !picked.is_empty() {
            return picked;
        }
    }
    visible
        .into_iter()
        .map(|f| CsvColumnPlan {
            name: f.wire.clone(),
            guard: guard_of(f),
        })
        .collect()
}

/// `&["a", "b"]`: the credentials a response leaves out.
fn secret_arg(secret: &[String]) -> String {
    let names: Vec<String> = secret.iter().map(|n| literal(n)).collect();
    format!("&[{}]", names.join(", "))
}

/// The transport crates of the run, one per service crate with a route, in crate order.
pub fn routes_packages(ctx: &GenContext<'_>) -> Result<Vec<RoutesPackage>, GenError> {
    let tree = ctx.tree;
    let plan = Plan::of(ctx)?;
    let index_of = ObjectIndex::build(tree, ctx.root);
    let reject = ctx.collection.config.api_unknown_fields() != Some(UnknownFieldsMode::Drop);
    let has_text_sort_case = model_has_text_sort_case(tree, ctx.root);
    let mut out = Vec::new();
    for service in service_packages_in(ctx, &plan)? {
        let mut entities = Vec::new();
        for (index, e) in service.entities.iter().enumerate() {
            let Some(s) = plan.structs.iter().find(|s| s.node == e.store.node) else {
                continue;
            };
            let Some(route) = &s.route else { continue };
            refuse(tree, &index_of, &plan, &format!("\"{}\"", s.name), s.node)?;
            let mut traversal_secrets = Vec::new();
            for (t, relation) in e.store.traversals.iter().zip(&route.traversals) {
                let target = plan.structs.iter().find(|s| s.node == t.target_node);
                if let Some(target) = target {
                    let subject = format!("\"{}.{}\"", s.name, relation.name);
                    refuse(tree, &index_of, &plan, &subject, target.node)?;
                }
                traversal_secrets.push(
                    target
                        .map(|s| row_secret(tree, ctx.root, s))
                        .unwrap_or_default(),
                );
            }
            // A sibling kind's member is one the model declares: dropped, not refused.
            let mut body = body_spec(tree, &s.fields, reject);
            for name in hierarchy_field_names(tree, ctx.root, s.node) {
                if !body.declared.contains(&name) {
                    body.declared.push(name);
                }
            }
            entities.push(RoutesEntity {
                index,
                path: route.path.clone(),
                list: list_spec_for_entity(tree, Some(s.node), &s.fields),
                body,
                export_columns: list_export_columns(tree, s.node, &s.fields),
                secret: row_secret(tree, ctx.root, s),
                traversal_secrets,
            });
        }
        let mut operations = Vec::new();
        for (index, o) in service.operations.iter().enumerate() {
            let base = match o.target {
                Some(t) => match entities.iter().find(|e| e.index == t) {
                    Some(e) => e.path.clone(),
                    // An operation on an entity the API does not serve has no route.
                    None => continue,
                },
                None => String::new(),
            };
            let binding = tree.children(o.names.node).iter().copied().find(|&c| {
                tree.node(c).type_name == TYPE_BINDING && tree.node(c).sub_type == SUBTYPE_REST
            });
            let declared =
                |attr| binding.and_then(|b| tree.attr(b, attr)?.as_str().map(str::to_string));
            let method = declared(ATTR_METHOD).map_or_else(
                || match o.names.kind {
                    OperationKind::Query => "get".to_string(),
                    OperationKind::Command => "post".to_string(),
                },
                |m| m.to_ascii_lowercase(),
            );
            let name = &o.names.name;
            let path = match declared(ATTR_PATH) {
                Some(p) => p.trim_start_matches('/').to_string(),
                None => {
                    let parts: Vec<&str> = [base.as_str(), if o.keyed { "{id}" } else { "" }, name]
                        .into_iter()
                        .filter(|p| !p.is_empty())
                        .collect();
                    parts.join("/")
                }
            };
            let secret = match index_of.ref_target(tree, o.names.node, ATTR_OUTPUT_REF) {
                Some(answered) => {
                    let subject = format!("operation \"{name}\"");
                    refuse(tree, &index_of, &plan, &subject, answered)?;
                    hidden(tree, &plan, answered)
                }
                None => Vec::new(),
            };
            operations.push(RoutesOperation {
                index,
                secret,
                method,
                path,
            });
        }
        if entities.is_empty() && operations.is_empty() {
            continue;
        }
        let package = RoutesPackage {
            name: format!("{}{HTTP_SUFFIX}", service.model),
            service,
            entities,
            operations,
            has_text_sort_case,
        };
        check_mounts(&package)?;
        out.push(package);
    }
    Ok(out)
}

/// Refuse two routes on one path and method (axum panics when such a router is built): a
/// declared operation's `binding.rest` over a derived route, or a transition named like a
/// relation. It reads the table [`lib_file`] mounts.
fn check_mounts(r: &RoutesPackage) -> Result<(), GenError> {
    for p in mounts(r) {
        for (i, (method, h)) in p.methods.iter().enumerate() {
            let Some((_, first)) = p.methods[..i].iter().find(|(m, _)| m == method) else {
                continue;
            };
            let name = |h: &str| h.strip_prefix(HANDLER_PREFIX).unwrap_or(h).to_string();
            let (verb, path) = (method.to_ascii_uppercase(), &p.path);
            return Err(GenError::new(
                ERR_NAME_COLLISION,
                format!(
                    "the routes {} and {} are both {verb} /{path}: give one a different path",
                    name(first),
                    name(h)
                ),
            ));
        }
    }
    Ok(())
}

// ---- the files -------------------------------------------------------------------------------

/// The shipped [`ServiceRoutesParts::render`], through `parts`.
pub fn render<P: ServiceRoutesParts + ?Sized>(
    parts: &P,
    ctx: &GenContext<'_>,
) -> Result<Vec<EmittedFile>, GenError> {
    let mut files = Vec::new();
    for r in routes_packages(ctx)? {
        let file = |rel: &str, text: String| EmittedFile::new(format!("{}/{rel}", r.name), text);
        files.push(file("Cargo.toml", parts.manifest(&r)));
        files.push(file("rustfmt.toml", RUSTFMT_TOML.to_string()));
        files.push(file("src/lib.rs", parts.lib_file(&r)));
        for e in &r.entities {
            let store = &r.service.entities[e.index].store;
            files.push(
                file(
                    &format!("src/{}.rs", store.module),
                    parts.entity_file(&r, e),
                )
                .from_node(ctx.tree.resolution_key(store.node)),
            );
        }
    }
    if !files.is_empty() {
        let mut crate_files = parts.http_crate();
        if model_has_text_sort_case(ctx.tree, ctx.root) {
            for f in &mut crate_files {
                if f.path == format!("{HTTP_CRATE}/src/lib.rs") {
                    f.content = fixed(BANNER, &http_rs(true));
                } else if f.path == format!("{HTTP_CRATE}/src/list_query.rs") {
                    f.content = fixed(BANNER, &list_query_rs(true));
                }
            }
        }
        let timers_on = ctx.collection.config.timers_generate();
        let has_timers_lib = ctx
            .collection
            .config
            .libraries
            .iter()
            .any(|l| l == "timers" || l.starts_with("timers/"));
        if timers_on {
            apply_timers_crate(&mut crate_files, HTTP_CRATE, http_rs_timed);
        }
        if timers_on || has_timers_lib {
            apply_timers_crate(&mut crate_files, HTTP_CRATE, http_rs_timers_endpoint);
        }
        files.extend(crate_files);
    }
    Ok(files)
}

/// The shipped [`ServiceRoutesParts::http_crate`]: `meta_http`.
pub fn http_crate() -> Vec<EmittedFile> {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, HTTP_CRATE);
    m.entry(
        "description",
        &toml_string("The REST mechanics of the generated MetaObjects transport crates."),
    );
    m.blank().table("dependencies");
    m.entry(
        SERVICE_CRATE,
        &format!("{{ path = \"../{SERVICE_CRATE}\", default-features = false }}"),
    );
    m.entry(
        STORE_CRATE,
        &format!("{{ path = \"../{STORE_CRATE}\", default-features = false }}"),
    );
    m.entry(SUPPORT_CRATE, &sibling_dep(SUPPORT_CRATE));
    m.entry("axum", AXUM);
    m.entry("serde", &toml_string("1"));
    m.entry("serde_json", &toml_string("1"));
    m.entry("serde_path_to_error", &toml_string("0.1"));
    m.entry("sqlx", SQLX);
    let file = |name: &str, text: String| EmittedFile::new(format!("{HTTP_CRATE}/{name}"), text);
    vec![
        file("Cargo.toml", m.finish()),
        file("rustfmt.toml", RUSTFMT_TOML.to_string()),
        file("src/lib.rs", fixed(BANNER, HTTP_RS)),
        file("src/list_query.rs", fixed(BANNER, &list_query_rs(false))),
    ]
}

/// The shipped [`ServiceRoutesParts::manifest`].
pub fn cargo_toml(r: &RoutesPackage) -> String {
    let s = &r.service;
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, &r.name);
    let package = if s.package.is_empty() {
        "the model's"
    } else {
        s.package.as_str()
    };
    m.entry(
        "description",
        &toml_string(&format!(
            "The REST routes of the MetaObjects package {package}."
        )),
    );
    m.blank().table("dependencies");
    let mut deps: BTreeSet<&str> = [HTTP_CRATE, SERVICE_CRATE, STORE_CRATE, s.name.as_str()].into();
    deps.insert(s.model.as_str());
    if let Some(c) = &s.contract {
        deps.insert(c.split("::").next().unwrap_or(c));
    }
    for dep in deps {
        m.entry(dep, &sibling_dep(dep));
    }
    m.entry("axum", AXUM);
    m.finish()
}

/// The shipped [`ServiceRoutesParts::entity_file`].
pub fn entity_file(r: &RoutesPackage, e: &RoutesEntity) -> String {
    let st = &r.service.entities[e.index].store;
    let mut items = Vec::new();
    let mut head = CodeWriter::new();
    head.line(format!(
        "//! The list and body rules of `{}`'s routes.",
        st.object
    ));
    head.blank();
    let mut uses = vec!["BodySpec", "CsvColumn", "CsvSpec", "ListSpec"];
    if !e.list.filters.is_empty() {
        uses.extend(["FilterRule", "Kind"]);
    }
    if !e.list.sorts.is_empty() {
        uses.push("SortRule");
    }
    uses.sort_unstable();
    head.use_list(HTTP_CRATE, &uses);
    items.push(head.finish().expect("balanced"));

    let strs = |names: &[String]| list("&[", names.iter().map(|n| literal(n)), "]");
    let filters = e.list.filters.iter().map(|f| {
        let ops: Vec<String> = f.ops.iter().map(|o| literal(o)).collect();
        let values = match &f.values {
            Some(v) => piece!["Some(", strs(v), ")"],
            None => piece!["None"],
        };
        padded(
            "FilterRule {",
            [
                piece![format!("field: {}", literal(&f.field))],
                piece!["ops: ", list("&[", ops, "]")],
                piece![format!("kind: Kind::{}", f.kind)],
                piece!["values: ", values],
            ],
            "}",
        )
    });
    let sorts = e.list.sorts.iter().enumerate().map(|(idx, (field, desc))| {
        if r.has_text_sort_case {
            let modes = e
                .list
                .sort_text_cases
                .get(idx)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let modes_lit: Vec<String> = modes.iter().map(|m| literal(m)).collect();
            padded(
                "SortRule {",
                [
                    piece![format!("field: {}", literal(field))],
                    piece![format!("descending: {desc}")],
                    piece!["text_sort_cases: ", list("&[", modes_lit, "]")],
                ],
                "}",
            )
        } else {
            padded(
                "SortRule {",
                [
                    piece![format!("field: {}", literal(field))],
                    piece![format!("descending: {desc}")],
                ],
                "}",
            )
        }
    });
    let path = &e.path;
    items.push(
        item(|w| {
            w.line(format!("/// What `GET /{path}` accepts."));
            w.assign(
                "pub static LIST: ListSpec =",
                padded(
                    "ListSpec {",
                    [
                        piece!["filters: ", list("&[", filters, "]")],
                        piece!["sorts: ", list("&[", sorts, "]")],
                        piece!["fields: ", strs(&e.list.fields)],
                    ],
                    "};",
                ),
            );
        })
        .expect("balanced"),
    );
    let b = &e.body;
    items.push(
        item(|w| {
            w.line(format!("/// What a body sent to `/{path}` may carry."));
            w.assign(
                "pub static BODY: BodySpec =",
                padded(
                    "BodySpec {",
                    [
                        piece!["declared: ", strs(&b.declared)],
                        piece!["create: ", strs(&b.create)],
                        piece!["create_required: ", strs(&b.create_required)],
                        piece!["update: ", strs(&b.update)],
                        piece!["update_not_null: ", strs(&b.update_not_null)],
                        piece![format!("reject_unknown: {}", b.reject_unknown)],
                    ],
                    "};",
                ),
            );
        })
        .expect("balanced"),
    );
    let csv_cols = e.export_columns.iter().map(|c| {
        padded(
            "CsvColumn {",
            [
                format!("name: {}", literal(&c.name)),
                format!("guard: {}", c.guard),
            ],
            "}",
        )
    });
    let segment = e.path.rsplit('/').next().unwrap_or(&e.path);
    items.push(
        item(|w| {
            w.line(format!(
                "/// CSV export columns for `GET /{path}?format=csv`."
            ));
            w.assign(
                "pub static EXPORT: CsvSpec =",
                padded(
                    "CsvSpec {",
                    [
                        piece![format!("filename: {}", literal(segment))],
                        piece!["columns: ", list("&[", csv_cols, "]")],
                    ],
                    "};",
                ),
            );
        })
        .expect("balanced"),
    );
    file(BANNER, &items)
}

/// The routes of one path: each method and its handler's name. The path is as `axum` tells
/// paths apart, so two that differ only in a placeholder's name are one route, mounted at the
/// first spelling.
struct PathRoutes {
    path: String,
    methods: Vec<(String, String)>,
}

/// `handler` is a name [`handler`] wrote (it mounts as `on_<name>`), or `refused`.
fn add(routes: &mut Vec<PathRoutes>, path: &str, method: &str, handler: String) {
    let handler = if handler == REFUSED {
        handler
    } else {
        format!("{HANDLER_PREFIX}{handler}")
    };
    let shape = route_shape(path);
    let i = match routes.iter().position(|p| route_shape(&p.path) == shape) {
        Some(i) => i,
        None => {
            routes.push(PathRoutes {
                path: path.to_string(),
                methods: Vec::new(),
            });
            routes.len() - 1
        }
    };
    routes[i].methods.push((method.to_string(), handler));
}

/// The package's route table, path by path in mount order: what [`lib_file`] mounts and
/// [`check_mounts`] checks. Each handler it names is one [`lib_file`] writes.
fn mounts(r: &RoutesPackage) -> Vec<PathRoutes> {
    let s = &r.service;
    let mut routes = Vec::new();
    for e in &r.entities {
        let st = &s.entities[e.index].store;
        let m = &st.module;
        let (path, keyed) = (&e.path, st.key.is_some());
        let item_path = format!("{path}/{{id}}");
        add(&mut routes, path, "get", format!("list_{m}"));
        if keyed {
            add(&mut routes, &item_path, "get", format!("get_{m}"));
        }
        if st.read_only {
            add(&mut routes, path, "post", REFUSED.to_string());
            if keyed {
                for verb in ["patch", "put", "delete"] {
                    add(&mut routes, &item_path, verb, REFUSED.to_string());
                }
            }
        } else {
            add(&mut routes, path, "post", format!("create_{m}"));
            if keyed {
                if st.append_only {
                    for verb in ["patch", "put", "delete"] {
                        add(&mut routes, &item_path, verb, REFUSED.to_string());
                    }
                } else {
                    add(&mut routes, &item_path, "patch", format!("update_{m}"));
                    add(&mut routes, &item_path, "put", format!("update_{m}"));
                    add(&mut routes, &item_path, "delete", format!("delete_{m}"));
                }
            }
        }
        if keyed {
            for t in &st.traversals {
                let at = format!("{item_path}/{}", t.relation);
                add(&mut routes, &at, "get", format!("{}_{m}", t.function));
            }
        }
        for c in &s.entities[e.index].commands {
            let at = format!("{item_path}/{}", c.transition.name);
            add(&mut routes, &at, "post", c.function.clone());
        }
    }
    for ro in &r.operations {
        let function = s.operations[ro.index].function.clone();
        add(&mut routes, &ro.path, &ro.method, function);
    }
    routes
}

/// The prefix of every handler's local, so no name the model gives an operation (`post`,
/// `router`, `refused`) can shadow what the router is built from.
const HANDLER_PREFIX: &str = "on_";
/// The handler every refused write verb mounts.
const REFUSED: &str = "refused";

/// A handler: `let on_<name> = move |<args>| async move { <body> };`, after a clone of the app.
fn handler(
    w: &mut CodeWriter,
    name: &str,
    args: &[&str],
    body: &[String],
    timer: Option<(&str, &str)>,
) {
    w.blank();
    w.line("let a = app.clone();");
    let name = format!("{HANDLER_PREFIX}{name}");
    let head = match args {
        [] => format!("let {name} = move || async move {{"),
        _ => format!("let {name} = move |{}| async move {{", args.join(", ")),
    };
    w.block_with(head, "};", |w| {
        if let Some((model_name, kind)) = timer {
            w.block_with("let timer_fut = async move {", "};", |w| {
                for l in body {
                    w.text(l);
                }
            });
            w.line(format!(
                "meta_http::timed({}, {}, timer_fut).await",
                literal(model_name),
                literal(kind)
            ));
        } else {
            for l in body {
                w.text(l);
            }
        }
    });
}

const ARG_RAW: &str = "RawQuery(raw): RawQuery";
const ARG_ID: &str = "Path(id): Path<String>";
const ARG_HEADERS: &str = "headers: HeaderMap";
const ARG_BODY: &str = "body: Bytes";

fn key_read(e: &ServiceEntity) -> String {
    match e.store.key.as_ref().map(|(_, ty)| ty.as_str()) {
        // A text key is any text, and the service takes it borrowed.
        Some("&str") => "let id = id.as_str();".to_string(),
        // A whole-number key is read into the key's own type: out of its range is `invalid_id`.
        Some(ty) => format!("let id: {ty} = meta_http::int_key(&id)?;"),
        None => "let id = meta_http::int_key::<i64>(&id)?;".to_string(),
    }
}

/// The service's type parameters and bounds, with the transport's: every piece shared across
/// the server's tasks.
fn bounds(s: &ServicePackage) -> Vec<String> {
    let mut out = Vec::new();
    for b in s.bounds() {
        let b = b.replace("crate::", &format!("{}::", s.name));
        let (param, _) = b.split_once(':').unwrap_or((&b, ""));
        if param == "A" {
            out.push("A: Send + Sync + 'static".to_string());
        } else {
            out.push(format!("{b} + 'static"));
        }
    }
    out.push("X: ActorSource<A>".to_string());
    out
}

/// The shipped [`ServiceRoutesParts::lib_file`].
pub fn lib_file(r: &RoutesPackage) -> String {
    let s = &r.service;
    let svc = &s.service;
    let label = if s.package.is_empty() {
        "the MetaObjects model that declares no package".to_string()
    } else {
        format!("the MetaObjects package `{}`", s.package)
    };
    let reports = r
        .entities
        .iter()
        .any(|e| s.entities[e.index].store.is_report);
    let mut items = Vec::new();
    let mut head = CodeWriter::new();
    head.line(format!(
        "//! The REST routes of {label} (ADR-0067 layer 5): each"
    ));
    head.line(format!(
        "//! route reads its request, calls one operation of [`{svc}`] and sends"
    ));
    head.line("//! what it answered. The rules are the service's.");
    head.blank();
    let mut modules: Vec<&str> = r
        .entities
        .iter()
        .map(|e| s.entities[e.index].store.module.as_str())
        .collect();
    modules.sort_unstable();
    for m in modules {
        head.line(format!("mod {m};"));
    }
    head.blank();
    head.line("use std::sync::Arc;");
    head.blank();
    head.line("use axum::Router;");
    head.line("use axum::body::Bytes;");
    head.line("use axum::extract::{Path, RawQuery};");
    head.line("use axum::http::HeaderMap;");
    // The head is finished once the routes are known: it imports the methods they use.
    items.push(String::new());

    items.push(
        item(|w| {
            w.line("/// The service, actor source, and row caps every route shares.");
            w.block("struct App<S, X> {", |w| {
                w.line("service: S,");
                w.line("actor: X,");
                w.line("export_max_rows: u64,");
                if reports {
                    w.line("report_max_rows: u64,");
                }
            });
        })
        .expect("balanced"),
    );

    let mut body = CodeWriter::new();
    body.line(format!(
        "let app = Arc::new(App {{ service, actor, export_max_rows{} }});",
        if reports { ", report_max_rows" } else { "" }
    ));
    for e in &r.entities {
        let se = &s.entities[e.index];
        let hide = secret_arg(&e.secret);
        let st = &se.store;
        let m = &st.module;
        let keyed = st.key.is_some();
        let listed = format!(
            "meta_http::list_with_export(raw.as_deref(), &{m}::LIST, Some(a.export_max_rows))?"
        );
        let read_list = if st.is_report {
            format!("let l = meta_http::report({listed}, a.report_max_rows)?;")
        } else {
            format!("let l = {listed};")
        };
        let timer = |kind| s.timers_on.then_some((st.model_name.as_str(), kind));
        if s.guarded {
            handler(
                &mut body,
                &format!("list_{m}"),
                &[ARG_RAW, ARG_HEADERS],
                &[
                    read_list.clone(),
                    "let actor = a.actor.actor(&headers);".to_string(),
                    format!(
                        "let out = a.service.list_{m}_page(actor.as_ref(), &l.query, &l.opts).await;"
                    ),
                    format!(
                        "meta_http::page_with_export(out, {hide}, l.export_csv.then_some(&{m}::EXPORT))"
                    ),
                ],
                timer("list"),
            );
        } else {
            handler(
                &mut body,
                &format!("list_{m}"),
                &[ARG_RAW],
                &[
                    read_list.clone(),
                    format!(
                        "meta_http::page_with_export(a.service.list_{m}_page(&l.query, &l.opts).await, {hide}, l.export_csv.then_some(&{m}::EXPORT))"
                    ),
                ],
                timer("list"),
            );
        }
        if keyed {
            let name = format!("get_{m}");
            if s.guarded {
                handler(
                    &mut body,
                    &name,
                    &[ARG_ID, ARG_HEADERS],
                    &[
                        key_read(se),
                        "let actor = a.actor.actor(&headers);".to_string(),
                        format!("let out = a.service.get_{m}(actor.as_ref(), id).await;"),
                        format!("meta_http::ok(out, {hide})"),
                    ],
                    timer("get"),
                );
            } else {
                handler(
                    &mut body,
                    &name,
                    &[ARG_ID],
                    &[
                        key_read(se),
                        format!("meta_http::ok(a.service.get_{m}(id).await, {hide})"),
                    ],
                    timer("get"),
                );
            }
        }
        if !st.read_only {
            let name = format!("create_{m}");
            handler(
                &mut body,
                &name,
                &[ARG_HEADERS, ARG_BODY],
                &[
                    format!("let check = {}::validate;", st.patch),
                    format!(
                        "let input = meta_http::create_body::<{}, _>(&body, &{m}::BODY, check)?;",
                        st.create
                    ),
                    "let actor = a.actor.actor(&headers);".to_string(),
                    format!(
                        "meta_http::created(a.service.create_{m}(actor.as_ref(), input).await, {hide})"
                    ),
                ],
                timer("create"),
            );
            if keyed && !st.append_only {
                let name = format!("update_{m}");
                handler(
                    &mut body,
                    &name,
                    &[ARG_ID, ARG_HEADERS, ARG_BODY],
                    &[
                        key_read(se),
                        format!("let check = {}::validate;", st.patch),
                        format!("let patch = meta_http::update_body(&body, &{m}::BODY, check)?;"),
                        "let actor = a.actor.actor(&headers);".to_string(),
                        format!(
                            "meta_http::ok(a.service.update_{m}(actor.as_ref(), id, patch).await, {hide})"
                        ),
                    ],
                    timer("update"),
                );
                let name = format!("delete_{m}");
                handler(
                    &mut body,
                    &name,
                    &[ARG_ID, ARG_HEADERS],
                    &[
                        key_read(se),
                        "let actor = a.actor.actor(&headers);".to_string(),
                        format!(
                            "meta_http::no_content(a.service.delete_{m}(actor.as_ref(), id).await)"
                        ),
                    ],
                    timer("delete"),
                );
            }
        }
        if keyed {
            for (t, target) in st.traversals.iter().zip(&e.traversal_secrets) {
                let function = format!("{}_{m}", t.function);
                let hide = secret_arg(target);
                if s.guarded {
                    handler(
                        &mut body,
                        &function,
                        &[ARG_ID, ARG_RAW, ARG_HEADERS],
                        &[
                            key_read(se),
                            "let (limit, offset) = meta_http::page_bounds(raw.as_deref())?;"
                                .to_string(),
                            "let actor = a.actor.actor(&headers);".to_string(),
                            format!(
                                "let out = a.service.{function}(actor.as_ref(), id, limit, offset).await;"
                            ),
                            format!("meta_http::ok(out, {hide})"),
                        ],
                        timer(&t.relation),
                    );
                } else {
                    handler(
                        &mut body,
                        &function,
                        &[ARG_ID, ARG_RAW],
                        &[
                            key_read(se),
                            "let (limit, offset) = meta_http::page_bounds(raw.as_deref())?;"
                                .to_string(),
                            format!(
                                "meta_http::ok(a.service.{function}(id, limit, offset).await, {hide})"
                            ),
                        ],
                        timer(&t.relation),
                    );
                }
            }
        }
        for c in &se.commands {
            handler(
                &mut body,
                &c.function,
                &[ARG_ID, ARG_HEADERS],
                &[
                    key_read(se),
                    "let actor = a.actor.actor(&headers);".to_string(),
                    format!(
                        "meta_http::ok(a.service.{}(actor.as_ref(), id).await, {hide})",
                        c.function
                    ),
                ],
                timer(&c.transition.name),
            );
        }
    }
    for ro in &r.operations {
        let o = &s.operations[ro.index];
        operation(&mut body, s, o, &secret_arg(&ro.secret));
    }
    let routes = mounts(r);
    if routes
        .iter()
        .any(|p| p.methods.iter().any(|(_, h)| h == REFUSED))
    {
        body.blank();
        body.line(format!("let {REFUSED} = meta_http::method_not_allowed;"));
    }
    body.blank();
    body.line("let mut router = Router::new();");
    // Every mount in order: a handler mounted again later is cloned, and the last mount takes it.
    let mounts: Vec<&str> = routes
        .iter()
        .flat_map(|p| p.methods.iter().map(|(_, h)| h.as_str()))
        .collect();
    let mut at = 0;
    for p in &routes {
        let mut chain = String::new();
        for (i, (method, h)) in p.methods.iter().enumerate() {
            at += 1;
            let clone = if mounts[at..].contains(&h.as_str()) {
                ".clone()"
            } else {
                ""
            };
            let sep = if i == 0 { "" } else { "." };
            chain.push_str(&format!("{sep}{method}({h}{clone})"));
        }
        body.line(format!(
            "router = router.route({}, {chain});",
            literal(&format!("/{}", p.path))
        ));
    }
    body.line("router");
    let body = body.finish().expect("balanced");
    // A route's first method is the free function; the rest chain on its method router.
    let mut methods: Vec<&str> = routes
        .iter()
        .filter_map(|p| p.methods.first().map(|(m, _)| m.as_str()))
        .collect();
    methods.sort_unstable();
    methods.dedup();
    head.use_list("axum::routing", &methods);
    // The crate imports in name order, as rustfmt would sort them.
    let mut crates = [
        format!("use {}::{svc};", s.name),
        "use meta_http::ActorSource;".to_string(),
    ];
    crates.sort();
    for line in crates {
        head.line(line);
    }
    items[0] = head.finish().expect("balanced");

    let generics = s.params().join(", ");
    items.push(
        item(|w| {
            w.line("/// The package's routes, to mount under the API root. `actor` reads who a request");
            w.line("/// runs for; `()` reads no one.");
            w.where_block(
                format!("pub fn router<{generics}, X>(service: {svc}<{generics}>, actor: X) -> Router"),
                &bounds(s),
                |w| {
                    w.line("router_with_export_max_rows(service, actor, meta_http::DEFAULT_EXPORT_MAX_ROWS)");
                },
            );
        })
        .expect("balanced"),
    );
    if reports {
        items.push(
            item(|w| {
                w.line("/// Like [`router`], setting the maximum number of rows `?format=csv` may export.");
                w.where_block(
                    format!(
                        "pub fn router_with_export_max_rows<{generics}, X>(service: {svc}<{generics}>, actor: X, export_max_rows: u64) -> Router"
                    ),
                    &bounds(s),
                    |w| {
                        w.line("router_with_max_rows(service, actor, export_max_rows, meta_http::DEFAULT_REPORT_MAX_ROWS)");
                    },
                );
            })
            .expect("balanced"),
        );
    }
    let (doc, name, caps) = if reports {
        (
            "/// Like [`router`], setting the maximum number of rows `?format=csv` may export and a report's list may answer.",
            "router_with_max_rows",
            "export_max_rows: u64, report_max_rows: u64",
        )
    } else {
        (
            "/// Like [`router`], setting the maximum number of rows `?format=csv` may export.",
            "router_with_export_max_rows",
            "export_max_rows: u64",
        )
    };
    items.push(
        item(|w| {
            w.line(doc);
            w.where_block(
                format!(
                    "pub fn {name}<{generics}, X>(service: {svc}<{generics}>, actor: X, {caps}) -> Router"
                ),
                &bounds(s),
                |w| {
                    w.text(&body);
                },
            );
        })
        .expect("balanced"),
    );
    file(BANNER, &items)
}

fn operation(w: &mut CodeWriter, s: &ServicePackage, o: &ServiceOperation, hide: &str) {
    let mut args = Vec::new();
    let mut lines = Vec::new();
    let mut call = vec!["actor.as_ref()".to_string()];
    if o.keyed {
        args.push(ARG_ID);
        let e = o
            .target
            .map(|t| &s.entities[t])
            .expect("a keyed operation has a target");
        lines.push(key_read(e));
        call.push("id".to_string());
    }
    args.push(ARG_HEADERS);
    if o.has_input {
        args.push(ARG_BODY);
        let contract = s.contract.as_deref().unwrap_or_default();
        lines.push(format!(
            "let input: {contract}::{}Input = meta_http::input_body(&body)?;",
            o.stem
        ));
        call.push("input".to_string());
    }
    if o.many && !o.command() {
        call.push("&Default::default()".to_string());
    }
    lines.push("let actor = a.actor.actor(&headers);".to_string());
    let call = format!("a.service.{}({}).await", o.function, call.join(", "));
    lines.push(if o.has_output {
        format!("meta_http::ok({call}, {hide})")
    } else {
        format!("meta_http::no_content({call})")
    });
    handler(
        w,
        &o.function,
        &args,
        &lines,
        s.timers_on
            .then_some((o.owner_key.as_str(), o.names.name.as_str())),
    );
}
