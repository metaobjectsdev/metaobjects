//! The `rules-names` generator: the rules names of each metadata package, one crate per package
//! (ADR-0067 §1, layer 0).
//!
//! The names layer is the tether between the model and hand-written code. A body, a policy or a
//! grant table that names a state, a transition, a permission or an error code through these
//! types stops compiling when the model renames it. For the package `acme::shop` the generator
//! writes:
//!
//! ```text
//! <out>/acme_shop_rules/Cargo.toml     the crate (the model crate, for the state enums)
//! <out>/acme_shop_rules/src/lib.rs     the package's names
//! ```
//!
//! `lib.rs` holds, as enums with `ALL` and a `const fn` per property:
//!
//! - `ShellError`: the wire codes the enforcing shell answers with on its own (ADR-0066 §6);
//! - a module per entity with a lifecycle (`order`), and in it a module per lifecycle field
//!   (`order::status`): `State` (the model's own enum for the field), `FIELD`, `STATES`,
//!   `INITIAL`, `TERMINAL`, and `Transition` with each transition's `from()` and `to()`;
//! - the entity's `Command`s, derived from its unclaimed transitions (ADR-0066 §2), each with
//!   its lifecycle and the `Permission` it asks the policy about (`None` when `@public`);
//! - `Operation`: the package's declared operations, with API, kind, permission, transitions and
//!   business errors;
//! - `Permission`: every permission a point of the package asks about, what a grant table
//!   names, with its dotted `name()`;
//! - `BusinessError`: the business errors the package's commands declare, with `code()`;
//! - a module per system with scheduled jobs (`warehouse_jobs`) and one per system with resources
//!   (`warehouse_resources`), each naming its nodes by full name.
//!
//! What the names ARE comes from [`metaobjects::rules_names::rules_names_of`], the same
//! derivations `cargo meta verify`'s rules gate checks, so a generated name and a verify message
//! never name two different permissions. An owned copy of this generator changes the file's
//! shape and keeps calling that walk. A package that declares no lifecycle and no operation gets
//! no crate, so a model without the rules vocabulary generates nothing here.

use metaobjects::config::ApiGuardMode;
use metaobjects::rules_names::{
    rules_names_of, shell_error_codes, system_jobs_of, system_resources_of,
};
use metaobjects::validate::util::ObjectIndex;
use metaobjects_codegen::generator::{
    ERR_NAME_COLLISION, ERR_UNSUPPORTED, EmittedFile, GenContext, GenError, Generator,
};
use metaobjects_codegen::layers::object_names::const_ident;
use metaobjects_codegen::layers::rules::{
    EntityNames, LifecycleNames, RULES_SUFFIX, RulesCrate, SystemJobsNames, SystemResourcesNames,
    permission_variant, rules_crates_in,
};
use metaobjects_codegen::names::{literal, pascal, type_ident};
use metaobjects_codegen::plan::Plan;
use metaobjects_codegen::writer::{
    CodeWriter, Manifest, Piece, RUSTFMT_TOML, file, flat, item, list, sibling_dep, toml_string,
};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 4;

/// The line every generated Rust file starts with.
pub const BANNER: &str = concat!(
    "// ",
    metaobjects_codegen::emitted::generated_header!("rules-names")
);

const MANIFEST_BANNER: &str = metaobjects_codegen::emitted::generated_header!("rules-names");

const DERIVES: &str = "#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]";

/// The rules-names generator.
#[derive(Debug, Clone, Copy, Default)]
pub struct RulesNamesGenerator;

impl Generator for RulesNamesGenerator {
    fn name(&self) -> &str {
        "rules-names"
    }

    fn identity(&self) -> String {
        format!("rules-names:{FORMAT}")
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        self.render(ctx)
    }
}

impl RulesNamesParts for RulesNamesGenerator {}

/// The pieces of the rules-names generator's output, one method each (ADR-0063 item 7). Each
/// default is the shipped piece: implement this for a generator of your own, override the
/// piece you want changed, and have its [`Generator::generate`] return `self.render(ctx)`
/// (the [`crate::entity::EntityParts`] example shows the shape). An override can call the
/// shipped piece, a public function of this module with the same name. Not a stability
/// contract: the methods may change in a minor release, and the CHANGELOG says when.
pub trait RulesNamesParts {
    /// Every file: one rules crate per package that declares a lifecycle or an operation.
    fn render(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        render(self, ctx)
    }

    /// A rules crate's `Cargo.toml`.
    fn manifest(&self, name: &str, c: &RulesCrate) -> String {
        cargo_toml(name, c)
    }

    /// A rules crate's `src/lib.rs`: every name of the package.
    fn lib_file(&self, c: &RulesCrate) -> Result<String, GenError> {
        lib_file(self, c)
    }

    /// The shell's error codes.
    fn shell_errors(&self, w: &mut CodeWriter) {
        shell_errors(w);
    }

    /// One entity's module: its lifecycles and its commands.
    fn entity_module(&self, w: &mut CodeWriter, e: &EntityNames) {
        entity_module(w, e);
    }

    /// The package's declared operations.
    fn operations(&self, w: &mut CodeWriter, c: &RulesCrate) {
        operations(w, c);
    }

    /// The package's permissions.
    fn permissions(&self, w: &mut CodeWriter, c: &RulesCrate) {
        permissions(w, c);
    }

    /// The package's business errors.
    fn business_errors(&self, w: &mut CodeWriter, c: &RulesCrate) {
        business_errors(w, c);
    }

    /// One system's `<system>_jobs.rs` module file.
    fn system_jobs_file(&self, sys: &SystemJobsNames) -> Result<String, GenError> {
        system_jobs_file(sys)
    }

    /// One system's `<system>_resources.rs` module file.
    fn system_resources_file(&self, sys: &SystemResourcesNames) -> Result<String, GenError> {
        system_resources_file(sys)
    }
}

/// The shipped [`RulesNamesParts::render`], through `parts`.
pub fn render<P: RulesNamesParts + ?Sized>(
    parts: &P,
    ctx: &GenContext<'_>,
) -> Result<Vec<EmittedFile>, GenError> {
    let guarded = ctx.collection.config.api_guard() == Some(ApiGuardMode::Required);
    if !guarded {
        let index = ObjectIndex::build(ctx.tree, ctx.root);
        let packages = rules_names_of(
            ctx.tree,
            ctx.root,
            &index,
            &ctx.collection.config.rules,
            &|_| true,
        );
        let in_scope =
            |key: &str| !ctx.reference_nodes.contains(key) && ctx.collection.in_scope(key);
        if packages.is_empty()
            && system_jobs_of(ctx.tree, ctx.root, &in_scope).is_empty()
            && system_resources_of(ctx.tree, ctx.root, &in_scope).is_empty()
        {
            return Ok(Vec::new());
        }
    }
    let plan = Plan::of(ctx)?;
    let selected = plan.selected_crates(ctx.entities)?;
    let crates = rules_crates_in(ctx, &plan)?;
    let mut files = Vec::new();
    for (base, c) in crates {
        // A run limited to some entities writes the rules crates of their packages only.
        if selected.as_ref().is_some_and(|sel| !sel.contains(&base)) {
            continue;
        }
        let name = format!("{base}{RULES_SUFFIX}");
        if plan.crates.contains_key(&name) {
            return Err(GenError::new(
                ERR_NAME_COLLISION,
                format!(
                    "the rules crate of {:?} and a model crate are both {name}",
                    c.package
                ),
            ));
        }
        files.push(EmittedFile::new(
            format!("{name}/Cargo.toml"),
            parts.manifest(&name, &c),
        ));
        files.push(EmittedFile::new(
            format!("{name}/rustfmt.toml"),
            RUSTFMT_TOML.to_string(),
        ));
        files.push(EmittedFile::new(
            format!("{name}/src/lib.rs"),
            parts.lib_file(&c)?,
        ));
        for sys in &c.systems {
            files.push(EmittedFile::new(
                format!("{name}/src/{}.rs", sys.module),
                parts.system_jobs_file(sys)?,
            ));
        }
        for sys in &c.resources {
            files.push(EmittedFile::new(
                format!("{name}/src/{}.rs", sys.module),
                parts.system_resources_file(sys)?,
            ));
        }
    }
    Ok(files)
}

// ---- emit ----------------------------------------------------------------------------------

/// The shipped [`RulesNamesParts::manifest`].
pub fn cargo_toml(name: &str, c: &RulesCrate) -> String {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, name);
    let package = if c.package.is_empty() {
        "the model's"
    } else {
        c.package.as_str()
    };
    m.entry(
        "description",
        &toml_string(&format!(
            "The rules names (states, transitions, commands, operations, permissions and errors) of the MetaObjects package {package}."
        )),
    );
    m.blank().table("dependencies");
    if let Some(model) = &c.model_crate {
        m.entry(model, &sibling_dep(model));
    }
    m.finish()
}

fn wrap(e: impl std::fmt::Display) -> GenError {
    GenError::new(ERR_UNSUPPORTED, e.to_string())
}

/// The shipped [`RulesNamesParts::lib_file`], through `parts`.
pub fn lib_file<P: RulesNamesParts + ?Sized>(
    parts: &P,
    c: &RulesCrate,
) -> Result<String, GenError> {
    let mut items = Vec::new();
    let header = item(|w| {
        if c.package.is_empty() {
            w.line("//! The rules names of the MetaObjects model that declares no package.");
        } else {
            w.line(format!(
                "//! The rules names of the MetaObjects package `{}`.",
                c.package
            ));
        }
        w.line("//!");
        w.line("//! Name a state, a transition, a permission or an error code through these types, and");
        w.line("//! code that names one the model renamed or removed stops compiling.");
    })
    .map_err(wrap)?;
    items.push(header);
    for sys in &c.systems {
        items.push(
            item(|w| {
                w.line(format!("pub mod {};", sys.module));
                w.line(format!("pub use {}::{};", sys.module, sys.enum_name));
            })
            .map_err(wrap)?,
        );
    }
    for sys in &c.resources {
        items.push(
            item(|w| {
                w.line(format!("pub mod {};", sys.module));
            })
            .map_err(wrap)?,
        );
    }
    if c.has_rules() {
        items.push(item(|w| parts.shell_errors(w)).map_err(wrap)?);
        for e in &c.entities {
            items.push(item(|w| parts.entity_module(w, e)).map_err(wrap)?);
        }
        if !c.operations.is_empty() {
            items.push(item(|w| parts.operations(w, c)).map_err(wrap)?);
        }
        items.push(item(|w| parts.permissions(w, c)).map_err(wrap)?);
        items.push(item(|w| parts.business_errors(w, c)).map_err(wrap)?);
    }
    Ok(file(BANNER, &items))
}

/// The shipped [`RulesNamesParts::system_jobs_file`].
pub fn system_jobs_file(sys: &SystemJobsNames) -> Result<String, GenError> {
    let variants: Vec<String> = sys.jobs.iter().map(|(_, v)| v.clone()).collect();
    let body = item(|w| {
        w.doc(&format!(
            "Scheduled jobs of system `{}`: each job's name, cron schedule, time zone and full name.",
            sys.system
        ));
        closed_enum(w, &sys.enum_name, &variants, |w| {
            match_fn(
                w,
                "The job's name in the model.",
                "name(self) -> &'static str",
                &sys.enum_name,
                sys.jobs.iter().map(|(j, v)| (v.clone(), str_lit(&j.name))),
            );
            match_fn(
                w,
                "The job's cron schedule as declared (`@schedule`).",
                "schedule(self) -> &'static str",
                &sys.enum_name,
                sys.jobs
                    .iter()
                    .map(|(j, v)| (v.clone(), str_lit(&j.schedule))),
            );
            match_fn(
                w,
                "The IANA time zone `@schedule` is read in (`\"UTC\"` when absent).",
                "time_zone(self) -> &'static str",
                &sys.enum_name,
                sys.jobs
                    .iter()
                    .map(|(j, v)| (v.clone(), str_lit(&j.time_zone))),
            );
        });
        for (j, _) in &sys.jobs {
            let doc = format!("The full name of job `{}`.", j.name);
            str_const(w, &doc, &format!("{}_FULL_NAME", const_ident(&j.name)), &j.full_name);
        }
    })
    .map_err(wrap)?;
    Ok(file(BANNER, &[body]))
}

/// The shipped [`RulesNamesParts::system_resources_file`].
pub fn system_resources_file(sys: &SystemResourcesNames) -> Result<String, GenError> {
    let head = format!(
        "//! Resources of system `{}`: each one's name, kind and full name.",
        sys.system
    );
    let mut items = vec![
        item(|w| {
            w.line(head);
        })
        .map_err(wrap)?,
    ];
    for (r, stem) in &sys.resources {
        items.push(
            item(|w| {
                let of = &r.name;
                w.doc(&format!("The name of resource `{of}`."));
                w.assign(
                    &format!("pub const {stem}_NAME: &str ="),
                    format!("{};", str_lit(of)),
                );
                str_const(
                    w,
                    &format!("The kind of resource `{of}`."),
                    &format!("{stem}_KIND"),
                    &r.kind,
                );
                str_const(
                    w,
                    &format!("The full name of resource `{of}`."),
                    &format!("{stem}_FULL_NAME"),
                    &r.full_name,
                );
            })
            .map_err(wrap)?,
        );
    }
    Ok(file(BANNER, &items))
}

/// A documented `pub const <ident>: &str`, after a blank line.
fn str_const(w: &mut CodeWriter, doc: &str, ident: &str, value: &str) {
    w.blank().doc(doc);
    w.assign(
        &format!("pub const {ident}: &str ="),
        format!("{};", str_lit(value)),
    );
}

/// `pub enum <name> { A, B }` and the `impl` head with `ALL`; `body` adds the rest of the impl.
fn closed_enum(
    w: &mut CodeWriter,
    name: &str,
    variants: &[String],
    body: impl FnOnce(&mut CodeWriter),
) {
    w.line(DERIVES);
    if variants.is_empty() {
        w.line(format!("pub enum {name} {{}}"));
    } else {
        w.block(format!("pub enum {name} {{"), |w| {
            for v in variants {
                w.line(format!("{v},"));
            }
        });
    }
    w.blank();
    w.block(format!("impl {name} {{"), |w| {
        w.doc("Every one.");
        w.assign(
            &format!("pub const ALL: &[{name}] ="),
            vec![
                list("&[", variants.iter().map(|v| format!("{name}::{v}")), "]"),
                ";".into(),
            ],
        );
        body(w);
    });
}

/// `pub const fn <head> { match self { Name::V => value, ... } }`, one arm per variant. An arm
/// that does not fit on one line puts its value in a block, as rustfmt does.
fn match_fn<V: Into<Piece>>(
    w: &mut CodeWriter,
    doc: &str,
    head: &str,
    name: &str,
    arms: impl IntoIterator<Item = (String, V)>,
) {
    w.blank().doc(doc);
    w.line("#[must_use]");
    let arms: Vec<(String, Piece)> = arms.into_iter().map(|(v, p)| (v, p.into())).collect();
    w.block(format!("pub const fn {head} {{"), |w| {
        if arms.is_empty() {
            w.line("match self {}");
            return;
        }
        w.block("match self {", |w| {
            for (v, value) in arms {
                let head = format!("{name}::{v} =>");
                if w.fits(&format!("{head} {},", flat(&value))) {
                    w.line(vec![Piece::from(format!("{head} ")), value, ",".into()]);
                } else {
                    w.block(format!("{head} {{"), |w| {
                        w.line(value);
                    });
                }
            }
        });
    });
}

fn str_lit(s: &str) -> String {
    literal(s)
}

/// The shipped [`RulesNamesParts::shell_errors`].
pub fn shell_errors(w: &mut CodeWriter) {
    let codes = shell_error_codes();
    let variants: Vec<String> = codes.iter().map(|c| type_ident(c)).collect();
    w.doc("A wire code the enforcing shell answers with on its own (ADR-0066 §6).");
    closed_enum(w, "ShellError", &variants, |w| {
        match_fn(
            w,
            "Its wire code.",
            "code(self) -> &'static str",
            "ShellError",
            variants
                .iter()
                .cloned()
                .zip(codes.iter().map(|c| str_lit(c))),
        );
    });
}

fn states(l: &LifecycleNames, of: &[String]) -> Vec<String> {
    of.iter()
        .map(|s| {
            format!(
                "State::{}",
                l.variants.get(s).map_or(s.as_str(), String::as_str)
            )
        })
        .collect()
}

fn lifecycle_module(w: &mut CodeWriter, entity: &str, l: &LifecycleNames) {
    let n = &l.names;
    w.prose(&format!(
        "The lifecycle of `{entity}.{}`: its states, initial and terminal states, and transitions.",
        n.field
    ));
    w.block(format!("pub mod {} {{", l.module), |w| {
        w.doc("A state of the lifecycle: the model's own enum for the field.");
        w.line(format!("pub use {} as State;", l.state_type));
        w.blank().doc("The lifecycle's field.");
        w.line(format!("pub const FIELD: &str = {};", str_lit(&n.field)));
        w.blank().doc("Every state, in the model's order.");
        w.assign(
            "pub const STATES: &[State] =",
            vec![list("&[", states(l, &n.states), "]"), ";".into()],
        );
        w.blank()
            .doc("The state a new record starts in (the field's `@default`).");
        w.line(format!(
            "pub const INITIAL: State = {};",
            states(l, std::slice::from_ref(&n.initial))[0]
        ));
        w.blank().doc("The states no transition leaves.");
        w.assign(
            "pub const TERMINAL: &[State] =",
            vec![list("&[", states(l, &n.terminal), "]"), ";".into()],
        );
        w.blank().doc("A transition of the lifecycle.");
        closed_enum(w, "Transition", &l.transitions, |w| {
            match_fn(
                w,
                "Its name in the model.",
                "name(self) -> &'static str",
                "Transition",
                l.transitions
                    .iter()
                    .cloned()
                    .zip(n.transitions.iter().map(|t| str_lit(&t.name))),
            );
            match_fn(
                w,
                "The states it may start from (`@from`).",
                "from(self) -> &'static [State]",
                "Transition",
                l.transitions.iter().cloned().zip(
                    n.transitions
                        .iter()
                        .map(|t| list("&[", states(l, &t.from), "]")),
                ),
            );
            match_fn(
                w,
                "The state it ends in (`@to`).",
                "to(self) -> State",
                "Transition",
                l.transitions.iter().cloned().zip(
                    n.transitions
                        .iter()
                        .map(|t| states(l, std::slice::from_ref(&t.to))[0].clone()),
                ),
            );
        });
    });
}

fn permission_value(p: Option<&String>, c: &dyn Fn(&str) -> String) -> String {
    match p {
        Some(p) => format!("Some(crate::Permission::{})", c(p)),
        None => "None".to_string(),
    }
}

/// The shipped [`RulesNamesParts::entity_module`].
pub fn entity_module(w: &mut CodeWriter, e: &EntityNames) {
    let n = &e.names;
    w.prose(&format!("The rules names of `{}`.", n.name));
    w.block(format!("pub mod {} {{", e.module), |w| {
        for (i, l) in e.lifecycles.iter().enumerate() {
            if i > 0 {
                w.blank();
            }
            lifecycle_module(w, &n.name, l);
        }
        if n.commands.is_empty() {
            return;
        }
        w.blank().prose(&format!(
            "A command derived from a transition of `{}` (ADR-0066 §2): it takes the key and \
             makes its transition.",
            n.name
        ));
        let permission = |p: &str| permission_variant(p);
        closed_enum(w, "Command", &e.commands, |w| {
            match_fn(
                w,
                "Its name in the model: its transition's.",
                "name(self) -> &'static str",
                "Command",
                e.commands
                    .iter()
                    .cloned()
                    .zip(n.commands.iter().map(|c| str_lit(&c.name))),
            );
            match_fn(
                w,
                "The field of the lifecycle its transition belongs to.",
                "lifecycle(self) -> &'static str",
                "Command",
                e.commands
                    .iter()
                    .cloned()
                    .zip(n.commands.iter().map(|c| str_lit(&c.lifecycle))),
            );
            match_fn(
                w,
                "The permission the shell asks the policy about; `None` when it is `@public`.",
                "permission(self) -> Option<crate::Permission>",
                "Command",
                e.commands.iter().cloned().zip(
                    n.commands
                        .iter()
                        .map(|c| permission_value(c.permission.as_ref(), &permission)),
                ),
            );
        });
    });
}

/// The shipped [`RulesNamesParts::operations`].
pub fn operations(w: &mut CodeWriter, c: &RulesCrate) {
    let ops = &c.operations;
    let vs = &c.operation_variants;
    w.doc("Whether an operation changes state or only reads.");
    closed_enum(
        w,
        "OperationKind",
        &["Command".to_string(), "Query".to_string()],
        |w| {
            match_fn(
                w,
                "The word the model uses: the operation's subtype.",
                "as_str(self) -> &'static str",
                "OperationKind",
                [
                    ("Command".to_string(), str_lit("command")),
                    ("Query".to_string(), str_lit("query")),
                ],
            );
        },
    );
    w.blank().doc("A declared operation of the package.");
    closed_enum(w, "Operation", vs, |w| {
        match_fn(
            w,
            "Its name in the model.",
            "name(self) -> &'static str",
            "Operation",
            vs.iter().cloned().zip(ops.iter().map(|o| str_lit(&o.name))),
        );
        match_fn(
            w,
            "The full name of the API that declares it.",
            "api(self) -> &'static str",
            "Operation",
            vs.iter().cloned().zip(ops.iter().map(|o| str_lit(&o.api))),
        );
        match_fn(
            w,
            "Whether it changes state or only reads.",
            "kind(self) -> OperationKind",
            "Operation",
            vs.iter().cloned().zip(
                ops.iter()
                    .map(|o| format!("OperationKind::{}", pascal(o.kind.as_str()))),
            ),
        );
        match_fn(
            w,
            "The permission the shell asks the policy about; `None` when it is `@public`.",
            "permission(self) -> Option<Permission>",
            "Operation",
            vs.iter()
                .cloned()
                .zip(ops.iter().map(|o| match &o.permission {
                    Some(p) => format!("Some(Permission::{})", c.permission(p)),
                    None => "None".to_string(),
                })),
        );
        match_fn(
            w,
            "The transitions a command may make (`@transitions`).",
            "transitions(self) -> &'static [&'static str]",
            "Operation",
            vs.iter().cloned().zip(
                ops.iter()
                    .map(|o| list("&[", o.transitions.iter().map(|t| str_lit(t)), "]")),
            ),
        );
        match_fn(
            w,
            "The business errors a command's body may return (`@errors`).",
            "errors(self) -> &'static [BusinessError]",
            "Operation",
            vs.iter().cloned().zip(ops.iter().map(|o| {
                list(
                    "&[",
                    o.errors
                        .iter()
                        .map(|e| format!("BusinessError::{}", c.error(e))),
                    "]",
                )
            })),
        );
    });
}

/// The shipped [`RulesNamesParts::permissions`].
pub fn permissions(w: &mut CodeWriter, c: &RulesCrate) {
    let vs: Vec<String> = c.permissions.iter().map(|(_, v)| v.clone()).collect();
    w.doc("A permission a point of the package asks about: what a grant table names.");
    closed_enum(w, "Permission", &vs, |w| {
        match_fn(
            w,
            "Its dotted name, as the policy is asked about it.",
            "name(self) -> &'static str",
            "Permission",
            c.permissions.iter().map(|(n, v)| (v.clone(), str_lit(n))),
        );
    });
}

/// The shipped [`RulesNamesParts::business_errors`].
pub fn business_errors(w: &mut CodeWriter, c: &RulesCrate) {
    let vs: Vec<String> = c.errors.iter().map(|(_, v)| v.clone()).collect();
    w.doc("A business error the package's commands declare (`@errors`).");
    closed_enum(w, "BusinessError", &vs, |w| {
        match_fn(
            w,
            "Its wire code.",
            "code(self) -> &'static str",
            "BusinessError",
            c.errors.iter().map(|(code, v)| (v.clone(), str_lit(code))),
        );
    });
}
