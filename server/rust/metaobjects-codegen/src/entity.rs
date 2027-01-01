//! The `entity` generator: serde structs, enums, value objects and the bodies a caller sends,
//! one crate per package.
//!
//! ADR-0065 maps a metadata package to a Cargo crate, because a crate is Rust's unit of
//! compilation and visibility. For the package `acme::billing` the generator writes:
//!
//! ```text
//! <out>/acme_billing/Cargo.toml       the crate (serde, the support crate, one path dependency per package it refers to)
//! <out>/acme_billing/rustfmt.toml     pins the formatting the files are written in
//! <out>/acme_billing/src/lib.rs       one `mod` per type and a `pub use` of each type
//! <out>/acme_billing/src/<type>.rs    one object: its struct, its enums and, for an entity, its create and patch bodies
//! <out>/meta_support/                 the wire types and validation checks every model crate uses
//! ```
//!
//! What becomes what:
//!
//! - a concrete `object.entity` or `object.value` becomes a `pub struct` with every
//!   EFFECTIVE field, so a field inherited through `extends` is a field of the struct;
//! - an entity also gets `<Name>Create` (what a caller sends to create one: no generated
//!   key, no read-only or derived member; a member the server fills is optional) and
//!   `<Name>Patch` (every member optional; a nullable member tells "set to null" from "leave
//!   alone");
//! - a value object, a create body and a patch body each have `validate()`, which returns
//!   every rule of the model the value breaks: lengths, bounds, item counts, patterns, text
//!   forms, the rules of a nested value object and, on a create body, the model's rules
//!   across members (`validator.comparison`, `requiredWhen`, `presentIff`, `atLeastOne`,
//!   `exactlyOne`, each under its `@condition`);
//! - a `field.enum` becomes a `pub enum` whose variants serialize as the member symbols
//!   (the wire form stays the symbol, as in every port). An enum declared on a field is
//!   named `<Object><Field>`; a shared enum (a root-level abstract `field.enum` that fields
//!   reach through `extends`) is one enum in its own file, named after the declaration;
//! - a field that is not `@required` (and is not part of the primary identity) is an
//!   `Option`; an array is a `Vec`; a `field.map` is a `BTreeMap<String, V>`;
//! - a `field.object` is the struct its `@objectRef` names, `Box`ed when the reference
//!   closes a cycle of by-value containment, and a reference into another package is a path
//!   dependency on that package's crate.
//!
//! A `decimal` is the support crate's exact `Decimal` (held as decimal text; its string form
//! never passes through a float) and a `duration` its `Duration`; both read and write the
//! portable wire form. `date`, `time`,
//! `timestamp`, `uuid` and `uri` stay `String`, as they are on the wire, and `validate()`
//! checks their form. `currency` is `i64` minor units and `inet` is `std::net::IpAddr`
//! (text when the field is `@lenient`). Navigation across relationships is not generated: a
//! relationship is not a field, and the foreign-key fields it is built on are.
//!
//! The output is already formatted (ADR-0063: no formatter runs in the generation path), and
//! each crate carries the `rustfmt.toml` its text was written under, so `cargo fmt` over the
//! output changes nothing and never makes a later run refuse a file.

use std::collections::HashSet;

use metaobjects::node::NodeId;
use metaobjects_codegen::emitted::{PATTERN_RS, VALIDATION_RS, WIRE_RS};
use metaobjects_codegen::generator::{EmittedFile, GenContext, GenError, Generator};
use metaobjects_codegen::names::{PRELUDE_TYPES, crate_name, literal, module_name};
use metaobjects_codegen::plan::{
    Class, CmpOp, Cond, CratePlan, CrossKind, CrossRule, EnumPlan, FieldPlan, Format, Kind,
    Literal, NullMembers, Operand, Plan, Presence, ProvidedStructPlan, SUPPORT_CRATE, StructPlan,
    Ty, dep_spec,
};
use metaobjects_codegen::sent_secrets::{debug_derive, debug_impl};
use metaobjects_codegen::writer::{
    CodeWriter, Manifest, Piece, RUSTFMT_TOML, file, fixed, item, list, sibling_dep, toml_string,
};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 5;

/// The line every generated Rust file starts with.
pub const BANNER: &str = concat!(
    "// ",
    metaobjects_codegen::emitted::generated_header!("entity")
);

const MANIFEST_BANNER: &str = metaobjects_codegen::emitted::generated_header!("entity");

const VALIDATION: &str = "meta_support::validation";
const WIRE: &str = "meta_support::wire";
/// The name a `validate()` body knows the support crate's checks by.
const CHECK: &str = "check";

/// The entity generator.
#[derive(Debug, Clone, Copy, Default)]
pub struct EntityGenerator;

impl Generator for EntityGenerator {
    fn name(&self) -> &str {
        "entity"
    }

    fn identity(&self) -> String {
        format!("entity:{FORMAT}")
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        self.render(ctx)
    }
}

impl EntityParts for EntityGenerator {}

/// The pieces of the entity generator's output, one method each (ADR-0063 item 7). Each
/// default is the shipped piece, so a generator of your own implements this, overrides the
/// piece it wants changed, and keeps taking every other change the shipped generator gets:
///
/// ```ignore
/// struct MyEntity;
///
/// impl EntityParts for MyEntity {
///     fn enum_item(&self, w: &mut CodeWriter, e: &EnumPlan) {
///         w.line("#[non_exhaustive]");
///         entity::enum_item(w, e);
///     }
/// }
///
/// impl Generator for MyEntity {
///     fn name(&self) -> &str {
///         "entity"
///     }
///     fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
///         self.render(ctx)
///     }
/// }
/// ```
///
/// An override can call the shipped piece, a public function of this module with the same
/// name, and add to it. These methods are not a stability contract: they may be renamed, split
/// or change signature in a minor release, and the CHANGELOG says when. Eject for a contract.
pub trait EntityParts {
    /// Every file: the support crate, then one model crate per package the run selects.
    fn render(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        render(self, ctx)
    }

    /// The support crate's files.
    fn support_crate(&self) -> Vec<EmittedFile> {
        support_crate()
    }

    /// A model crate's `Cargo.toml`.
    fn manifest(&self, name: &str, c: &CratePlan) -> String {
        cargo_toml(name, c)
    }

    /// A model crate's `src/lib.rs`: each module and what it exports.
    fn lib_file(&self, package: &str, items: &[(String, Vec<String>)]) -> String {
        lib_file(package, items)
    }

    /// One object's file: its struct, its create and patch bodies with their `validate()`
    /// (or, for a value object, its own `validate()`), and its enums.
    fn struct_file(
        &self,
        plan: &Plan,
        s: &StructPlan,
        current: &str,
        q: &Qualifier<'_>,
    ) -> Result<String, GenError> {
        struct_file(self, plan, s, current, q)
    }

    /// One of an object's structs: the read type, the create body or the patch body.
    fn struct_item(
        &self,
        w: &mut CodeWriter,
        plan: &Plan,
        s: &StructPlan,
        shape: Shape,
        current: &str,
        q: &Qualifier<'_>,
    ) {
        struct_item(w, plan, s, shape, current, q);
    }

    /// The `validate()` of one of an object's structs.
    fn validate_item(
        &self,
        w: &mut CodeWriter,
        plan: &Plan,
        s: &StructPlan,
        shape: Shape,
        q: &Qualifier<'_>,
    ) {
        validate_item(w, plan, s, shape, q);
    }

    /// One enum.
    fn enum_item(&self, w: &mut CodeWriter, e: &EnumPlan) {
        enum_item(w, e);
    }
}

/// The shipped [`EntityParts::render`], through `parts`.
pub fn render<P: EntityParts + ?Sized>(
    parts: &P,
    ctx: &GenContext<'_>,
) -> Result<Vec<EmittedFile>, GenError> {
    let plan = Plan::of(ctx)?;
    let selected = plan.selected_crates(ctx.entities)?;
    let mut files = parts.support_crate();
    for (cname, c) in &plan.crates {
        if selected.as_ref().is_some_and(|sel| !sel.contains(cname)) {
            continue;
        }
        model_crate(parts, &plan, cname, c, &mut files)?;
    }
    Ok(files)
}

// ---- crates ----------------------------------------------------------------------------

/// The crate of wire types and checks the model crates share. It is generated, so the
/// output depends on nothing from MetaObjects.
pub fn support_crate() -> Vec<EmittedFile> {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, SUPPORT_CRATE);
    m.entry(
        "description",
        &toml_string(
            "Wire types and validation checks for the generated MetaObjects model crates.",
        ),
    );
    m.blank()
        .table("dependencies")
        .entry("serde", &toml_string("1"));
    let manifest = m.finish();
    let mut w = CodeWriter::new();
    w.line(BANNER).blank();
    w.line("//! What every generated model crate uses: the exact `Decimal` and the ISO-8601");
    w.line("//! `Duration` of the wire form, and the checks `validate()` is written in.");
    w.blank();
    for module in ["pattern", "validation", "wire"] {
        w.line(format!("pub mod {module};"));
    }
    let lib = w
        .finish()
        .expect("the support crate's lib.rs opens no block");
    let file = |name: &str, text: &str| {
        EmittedFile::new(format!("{SUPPORT_CRATE}/{name}"), text.to_string())
    };
    vec![
        file("Cargo.toml", &manifest),
        file("rustfmt.toml", RUSTFMT_TOML),
        file("src/lib.rs", &lib),
        file("src/pattern.rs", &fixed(BANNER, PATTERN_RS)),
        file("src/validation.rs", &fixed(BANNER, VALIDATION_RS)),
        file("src/wire.rs", &fixed(BANNER, WIRE_RS)),
    ]
}

fn model_crate<P: EntityParts + ?Sized>(
    parts: &P,
    plan: &Plan,
    cname: &str,
    c: &CratePlan,
    files: &mut Vec<EmittedFile>,
) -> Result<(), GenError> {
    files.push(EmittedFile::new(
        format!("{cname}/Cargo.toml"),
        parts.manifest(cname, c),
    ));
    files.push(EmittedFile::new(
        format!("{cname}/rustfmt.toml"),
        RUSTFMT_TOML.to_string(),
    ));
    let q = Qualifier::of(plan, c);

    let mut lib_items: Vec<(String, Vec<String>)> = Vec::new();
    for &i in &c.structs {
        let s = &plan.structs[i];
        let mut exports = vec![s.type_name.clone()];
        if s.has_inputs() {
            exports.push(s.create_name());
            exports.push(s.patch_name());
        }
        exports.extend(s.enums.iter().map(|e| e.type_name.clone()));
        lib_items.push((s.module(), exports));
        let text = parts.struct_file(plan, s, cname, &q)?;
        files.push(
            EmittedFile::new(format!("{cname}/src/{}.rs", s.module()), text).from_node(&s.key),
        );
    }
    for (_, e) in &c.shared_enums {
        let module = module_name(&e.type_name);
        lib_items.push((module.clone(), vec![e.type_name.clone()]));
        let text = file(BANNER, &[item(|w| parts.enum_item(w, e))?]);
        files.push(EmittedFile::new(format!("{cname}/src/{module}.rs"), text));
    }
    lib_items.sort();
    files.push(EmittedFile::new(
        format!("{cname}/src/lib.rs"),
        parts.lib_file(&c.package, &lib_items),
    ));
    Ok(())
}

/// The shipped [`EntityParts::manifest`].
pub fn cargo_toml(name: &str, c: &CratePlan) -> String {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, name);
    if !c.package.is_empty() {
        m.entry(
            "description",
            &toml_string(&format!(
                "Generated from the MetaObjects package {}.",
                c.package
            )),
        );
    }
    m.blank().table("dependencies");
    m.entry("serde", r#"{ version = "1", features = ["derive"] }"#);
    m.entry(SUPPORT_CRATE, &sibling_dep(SUPPORT_CRATE));
    for dep in &c.deps {
        m.entry(dep, &dep_spec(&c.external_deps, dep));
    }
    m.finish()
}

/// The shipped [`EntityParts::lib_file`].
pub fn lib_file(package: &str, items: &[(String, Vec<String>)]) -> String {
    let mut w = CodeWriter::new();
    w.line(BANNER).blank();
    if package.is_empty() {
        w.line("//! Generated from the MetaObjects model that declares no package.");
    } else {
        w.line(format!(
            "//! Generated from the MetaObjects package `{package}`."
        ));
    }
    w.blank();
    for (module, _) in items {
        w.line(format!("mod {module};"));
    }
    w.blank();
    for (module, exports) in items {
        for e in exports {
            w.line(format!("pub use {module}::{e};"));
        }
    }
    w.finish().expect("a lib.rs opens no block")
}

// ---- text ------------------------------------------------------------------------------

fn text(s: impl Into<String>) -> Piece {
    Piece::Text(s.into())
}

/// Spells a std type by its short name, or by its full path in a crate that declares a type
/// with the same name (an object called `Option` must not capture the field types).
#[derive(Default)]
pub struct Qualifier<'a> {
    shadowed: HashSet<&'a str>,
}

impl<'a> Qualifier<'a> {
    /// The qualifier of the crate `c`: the std types its own types shadow.
    pub fn of(plan: &'a Plan, c: &'a CratePlan) -> Self {
        let shadowed = c
            .structs
            .iter()
            .flat_map(|&i| {
                let s = &plan.structs[i];
                std::iter::once(s.type_name.as_str())
                    .chain(s.enums.iter().map(|e| e.type_name.as_str()))
            })
            .chain(c.shared_enums.iter().map(|(_, e)| e.type_name.as_str()))
            .filter(|n| PRELUDE_TYPES.contains(n))
            .collect();
        Qualifier { shadowed }
    }

    /// `short`, or `full` when the crate declares a type named `short`.
    pub fn std(&self, short: &'static str, full: &'static str) -> &'static str {
        if self.shadowed.contains(short) {
            full
        } else {
            short
        }
    }

    pub fn vec(&self) -> &'static str {
        self.std("Vec", "std::vec::Vec")
    }

    pub fn option(&self) -> &'static str {
        self.std("Option", "std::option::Option")
    }
}

fn render_ty(ty: &Ty, current: &str, q: &Qualifier<'_>) -> String {
    match ty {
        Ty::Str => q.std("String", "std::string::String").to_string(),
        Ty::Prim(p) => (*p).to_string(),
        Ty::Ip => "std::net::IpAddr".to_string(),
        Ty::Decimal => format!("{WIRE}::Decimal"),
        Ty::Duration => format!("{WIRE}::Duration"),
        Ty::Ref(r) => r.rust_path(current),
        Ty::Map(v) => format!(
            "std::collections::BTreeMap<{}, {}>",
            q.std("String", "std::string::String"),
            render_ty(v, current, q)
        ),
    }
}

/// Which of an object's three types a member belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    Read,
    Create,
    Patch,
}

/// How a member holds its value.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Access {
    /// `T`.
    Plain,
    /// `Option<T>`.
    Opt,
    /// `Option<Option<T>>`: absent, null, or set.
    Tri,
}

fn access(f: &FieldPlan, shape: Shape) -> Access {
    match shape {
        Shape::Read if f.optional || f.credential => Access::Opt,
        Shape::Read => Access::Plain,
        Shape::Create if f.create == Presence::Optional => Access::Opt,
        Shape::Create => Access::Plain,
        // A member the model lets be null is nullable in a patch; any other is set or left.
        Shape::Patch if !f.patch_not_null => Access::Tri,
        Shape::Patch => Access::Opt,
    }
}

fn in_shape(f: &FieldPlan, shape: Shape) -> bool {
    match shape {
        Shape::Read => true,
        Shape::Create => f.create != Presence::Absent,
        Shape::Patch => f.patch,
    }
}

fn member_type(f: &FieldPlan, shape: Shape, current: &str, q: &Qualifier<'_>) -> String {
    let mut text = render_ty(&f.ty, current, q);
    if f.boxed {
        text = format!("{}<{text}>", q.std("Box", "std::boxed::Box"));
    }
    if f.array {
        text = format!("{}<{text}>", q.vec());
    }
    match access(f, shape) {
        Access::Plain => text,
        Access::Opt => format!("{}<{text}>", q.option()),
        Access::Tri => format!("{0}<{0}<{text}>>", q.option()),
    }
}

/// The shipped [`EntityParts::enum_item`].
pub fn enum_item(w: &mut CodeWriter, e: &EnumPlan) {
    if let Some(doc) = &e.doc {
        w.doc(doc);
    }
    w.line(
        "#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]",
    );
    w.block(format!("pub enum {} {{", e.type_name), |w| {
        for m in &e.members {
            if m.variant != m.wire {
                w.line(format!("#[serde(rename = {})]", literal(&m.wire)));
            }
            w.line(format!("{},", m.variant));
        }
    });
    w.blank();
    w.block(format!("impl {} {{", e.type_name), |w| {
        w.line("/// The wire spelling of the member.");
        w.block("pub const fn as_str(self) -> &'static str {", |w| {
            w.block("match self {", |w| {
                for m in &e.members {
                    w.line(format!(
                        "{}::{} => {},",
                        e.type_name,
                        m.variant,
                        literal(&m.wire)
                    ));
                }
            });
        });
    });
}

/// The shipped [`EntityParts::struct_item`].
pub fn struct_item(
    w: &mut CodeWriter,
    plan: &Plan,
    s: &StructPlan,
    shape: Shape,
    current: &str,
    q: &Qualifier<'_>,
) {
    let (name, derive_default) = match shape {
        Shape::Read => (s.type_name.clone(), false),
        Shape::Create => (s.create_name(), false),
        Shape::Patch => (s.patch_name(), true),
    };
    match shape {
        Shape::Read => {
            if let Some(doc) = &s.doc {
                w.doc(doc);
            }
        }
        Shape::Create => {
            w.doc(&format!(
                "What a caller sends to create one `{}`: the members the server does not fill itself.",
                s.type_name
            ));
        }
        Shape::Patch => {
            w.doc(&format!(
                "A change to one `{}`: a member left `None` is not touched. A member the model lets be",
                s.type_name
            ));
            w.doc("null is `Some(None)` to set it to null.");
        }
    }
    let default = if derive_default { "Default, " } else { "" };
    let members: Vec<&FieldPlan> = s.fields.iter().filter(|f| in_shape(f, shape)).collect();
    let debug = debug_derive(&members);
    w.line(format!(
        "#[derive({debug}Clone, {default}PartialEq, serde::Serialize, serde::Deserialize)]"
    ));
    if members.is_empty() {
        w.line(format!("pub struct {name} {{}}"));
        return;
    }
    w.block(format!("pub struct {name} {{"), |w| {
        for &f in &members {
            if let Some(doc) = &f.doc {
                w.doc(doc);
            }
            let mut attrs: Vec<String> = Vec::new();
            let bare = f.ident.strip_prefix("r#").unwrap_or(&f.ident);
            if bare != f.wire {
                attrs.push(format!("rename = {}", literal(&f.wire)));
            }
            match access(f, shape) {
                Access::Plain => {}
                Access::Opt if shape == Shape::Patch => {
                    attrs.push("default".to_string());
                    attrs.push("skip_serializing_if = \"Option::is_none\"".to_string());
                }
                Access::Opt => {
                    // A request body leaves out what the caller did not set: a `null` there
                    // would be a value. A value object follows the project's
                    // `wire.nullMembers`; a row's own null is always written (ADR-0019), and a
                    // credential is never part of a row.
                    if shape == Shape::Create
                        || f.credential
                        || (s.is_value && plan.null_members == NullMembers::Omit)
                    {
                        if f.credential && shape == Shape::Read {
                            attrs.push("default".to_string());
                        }
                        attrs.push("skip_serializing_if = \"Option::is_none\"".to_string());
                    }
                }
                Access::Tri => {
                    attrs.push("default".to_string());
                    attrs.push(format!("deserialize_with = \"{WIRE}::present\""));
                    attrs.push("skip_serializing_if = \"Option::is_none\"".to_string());
                }
            }
            if f.ty.has_float() {
                attrs.push(format!("serialize_with = \"{WIRE}::float\""));
            }
            // rustfmt breaks an attribute's arguments without a trailing comma, a form the
            // writer's lists do not have, so arguments that do not fit one line are written
            // as one attribute each.
            let joined = format!("#[serde({})]", attrs.join(", "));
            if attrs.is_empty() {
            } else if w.fits(&joined) {
                w.line(joined);
            } else {
                for a in attrs {
                    w.line(format!("#[serde({a})]"));
                }
            }
            w.line(format!(
                "pub {}: {},",
                f.ident,
                member_type(f, shape, current, q)
            ));
        }
    });
    debug_impl(w, &name, &members);
}

// ---- validate() ------------------------------------------------------------------------

/// A statement of a `validate()` body.
enum Stmt {
    Line(Piece),
    /// `head rhs`, laid out as rustfmt lays out an assignment.
    Assign(String, Piece),
    Block(String, Vec<Stmt>),
}

fn write_stmts(w: &mut CodeWriter, stmts: Vec<Stmt>) {
    for s in stmts {
        match s {
            Stmt::Line(p) => {
                w.line(p);
            }
            Stmt::Assign(head, rhs) => {
                w.assign(&head, rhs);
            }
            Stmt::Block(head, body) => {
                w.block(head, |w| write_stmts(w, body));
            }
        }
    }
}

fn call(function: &str, args: Vec<String>) -> Stmt {
    Stmt::Line(list(&format!("{CHECK}::{function}("), args, ");"))
}

fn bind(name: &str, function: &str, args: Vec<String>) -> Stmt {
    Stmt::Assign(
        format!("let {name} ="),
        list(&format!("{CHECK}::{function}("), args, ");"),
    )
}

fn member(recv: &str, f: &FieldPlan) -> String {
    format!("{recv}.{}", f.ident)
}

/// `Option<&str>` of a text member.
fn str_value(recv: &str, f: &FieldPlan, a: Access) -> String {
    let m = member(recv, f);
    match a {
        Access::Plain => format!("Some({m}.as_str())"),
        Access::Opt => format!("{m}.as_deref()"),
        Access::Tri => format!("{WIRE}::set(&{m}).map(|v| v.as_str())"),
    }
}

/// `Option<T>` of a `Copy` member.
fn copy_value(recv: &str, f: &FieldPlan, a: Access) -> String {
    let m = member(recv, f);
    match a {
        Access::Plain => format!("Some({m})"),
        Access::Opt => m,
        Access::Tri => format!("{WIRE}::set(&{m}).copied()"),
    }
}

/// `Option<T>` of a member that is cloned to be compared.
fn clone_value(recv: &str, f: &FieldPlan, a: Access) -> String {
    let m = member(recv, f);
    match a {
        Access::Plain => format!("Some({m}.clone())"),
        Access::Opt => format!("{m}.clone()"),
        Access::Tri => format!("{WIRE}::set(&{m}).cloned()"),
    }
}

fn opt_usize(v: Option<u64>) -> String {
    v.map_or_else(|| "None".to_string(), |n| format!("Some({n})"))
}

/// A numeric bound as a literal of the member's own type; `None` when the type cannot
/// hold it, in which case every value is on the right side of it.
fn bound(n: Option<&serde_json::Number>, f: &FieldPlan, is_min: bool) -> String {
    let Some(n) = n else {
        return "None".to_string();
    };
    let some = |s: String| format!("Some({s})");
    match f.kind {
        Kind::Decimal => format!("{WIRE}::Decimal::parse({}).ok()", literal(&n.to_string())),
        Kind::Double | Kind::Float => match n.as_f64() {
            Some(v) if f.kind == Kind::Float && v.abs() > f64::from(f32::MAX) => "None".to_string(),
            Some(v) => some(format!("{v:?}")),
            None => "None".to_string(),
        },
        _ => {
            // A whole-number member: a fractional bound tightens to the next whole number.
            let whole = n.as_i64().or_else(|| {
                n.as_f64().map(|v| {
                    if is_min {
                        v.ceil() as i64
                    } else {
                        v.floor() as i64
                    }
                })
            });
            match whole {
                Some(v) if f.kind == Kind::Int => some(
                    v.clamp(i64::from(i32::MIN), i64::from(i32::MAX))
                        .to_string(),
                ),
                Some(v) => some(v.to_string()),
                None => "None".to_string(),
            }
        }
    }
}

fn format_check(format: Format) -> (&'static str, &'static str) {
    match format {
        Format::Hostname => ("is_hostname", "be a hostname"),
        Format::Email => ("is_email", "be an email address"),
        Format::AbsoluteUri => ("is_absolute_uri", "be an absolute URI"),
        Format::Uuid => ("is_uuid", "be a UUID"),
        Format::Date => ("is_date", "be an ISO 8601 date"),
        Format::Time => ("is_time", "be an ISO 8601 time"),
        Format::Timestamp => ("is_timestamp", "be an ISO 8601 timestamp"),
    }
}

/// Helper function name validating an externally-provided value object `p`, qualified by its
/// package when another provided value object has the same type name.
pub(crate) fn provided_validate_fn_name(plan: &Plan, p: &ProvidedStructPlan) -> String {
    let name = module_name(&p.type_name);
    let shared = plan
        .provided_structs
        .iter()
        .any(|o| o.node != p.node && module_name(&o.type_name) == name);
    if shared {
        format!("validate_{}_{name}", crate_name(&p.package))
    } else {
        format!("validate_{name}")
    }
}

/// The checks of one member's own rules for `shape`.
fn member_checks(
    plan: &Plan,
    recv: &str,
    f: &FieldPlan,
    shape: Shape,
    a: Access,
    out: &mut Vec<Stmt>,
) {
    let name = literal(&f.wire);
    let m = member(recv, f);
    let rules = match shape {
        Shape::Read => &f.rules,
        Shape::Create => &f.create_rules,
        Shape::Patch => &f.patch_rules,
    };
    // A nested value object carries rules of its own. An entity reached by value is a row
    // the server returned, which has none.
    let nested_gen =
        f.ty.type_ref()
            .filter(|_| f.kind == Kind::Object)
            .and_then(|t| plan.struct_of(t))
            .is_some_and(|i| !plan.structs[i].is_entity);
    let nested_provided =
        f.ty.type_ref()
            .filter(|_| f.kind == Kind::Object)
            .and_then(|t| plan.provided_struct_of(t));
    let map_provided =
        f.ty.type_ref()
            .filter(|_| f.kind == Kind::Map)
            .and_then(|t| plan.provided_struct_of(t));
    let over_items = |each: &dyn Fn(&str) -> Stmt| match a {
        Access::Plain => each(&format!("{m}.iter()")),
        Access::Opt => each(&format!("{m}.iter().flatten()")),
        Access::Tri => Stmt::Block(
            format!("if let Some(items) = {WIRE}::set(&{m}) {{"),
            vec![each("items.iter()")],
        ),
    };
    let item_prefix = || {
        Stmt::Line(text(format!(
            "let prefix = format!(\"{}[{{at}}]\");",
            f.wire
        )))
    };
    let one_of = |field: &str, value: String| {
        let members: Vec<String> = rules.one_of.iter().map(|v| literal(v)).collect();
        call(
            "format",
            vec![
                "&mut out".into(),
                field.to_string(),
                value,
                format!("|v| matches!(v, {})", members.join(" | ")),
                literal(&format!("be one of {}", rules.one_of.join(", "))),
            ],
        )
    };
    let digits = |field: &str, value: String, (precision, scale): (u64, u64)| {
        call(
            "decimal",
            vec![
                "&mut out".into(),
                field.to_string(),
                value,
                precision.to_string(),
                scale.to_string(),
            ],
        )
    };
    if f.array {
        if let Some(d) = rules.digits {
            out.push(over_items(&|items| {
                Stmt::Block(
                    format!("for (at, value) in {items}.enumerate() {{"),
                    vec![item_prefix(), digits("&prefix", "Some(value)".into(), d)],
                )
            }));
        }
        if !rules.one_of.is_empty() {
            out.push(over_items(&|items| {
                Stmt::Block(
                    format!("for (at, value) in {items}.enumerate() {{"),
                    vec![
                        item_prefix(),
                        one_of("&prefix", "Some(value.as_str())".into()),
                    ],
                )
            }));
        }
        if rules.min_items.is_some() || rules.max_items.is_some() {
            let count = match a {
                Access::Plain => format!("Some({m}.len())"),
                Access::Opt => format!("{m}.as_ref().map(|v| v.len())"),
                Access::Tri => format!("{WIRE}::set(&{m}).map(|v| v.len())"),
            };
            out.push(call(
                "items",
                vec![
                    "&mut out".into(),
                    name.clone(),
                    count,
                    opt_usize(rules.min_items),
                    opt_usize(rules.max_items),
                ],
            ));
        }
        if nested_gen || nested_provided.is_some() {
            let validate_expr = match nested_provided {
                Some(p) => format!("{}(value)", provided_validate_fn_name(plan, p)),
                None => "value.validate()".to_string(),
            };
            out.push(over_items(&|items| {
                Stmt::Block(
                    format!("for (at, value) in {items}.enumerate() {{"),
                    vec![
                        item_prefix(),
                        call(
                            "nested",
                            vec!["&mut out".into(), "&prefix".into(), validate_expr.clone()],
                        ),
                    ],
                )
            }));
        }
        return;
    }
    if rules.min_len.is_some() || rules.max_len.is_some() {
        out.push(call(
            "length",
            vec![
                "&mut out".into(),
                name.clone(),
                str_value(recv, f, a),
                opt_usize(rules.min_len),
                opt_usize(rules.max_len),
            ],
        ));
    }
    for pattern in rules.pattern.iter().chain(rules.extra_patterns.iter()) {
        out.push(call(
            "pattern",
            vec![
                "&mut out".into(),
                name.clone(),
                str_value(recv, f, a),
                literal(pattern),
            ],
        ));
    }
    if rules.min.is_some() || rules.max.is_some() {
        let value = if f.kind == Kind::Decimal {
            clone_value(recv, f, a)
        } else {
            copy_value(recv, f, a)
        };
        out.push(call(
            "range",
            vec![
                "&mut out".into(),
                name.clone(),
                value,
                bound(rules.min.as_ref(), f, true),
                bound(rules.max.as_ref(), f, false),
            ],
        ));
    }
    if let Some(d) = rules.digits {
        let value = match a {
            Access::Plain => format!("Some(&{m})"),
            Access::Opt => format!("{m}.as_ref()"),
            Access::Tri => format!("{WIRE}::set(&{m})"),
        };
        out.push(digits(&name, value, d));
    }
    if !rules.one_of.is_empty() {
        out.push(one_of(&name, str_value(recv, f, a)));
    }
    if let Some(format) = rules.format {
        let (check, must) = format_check(format);
        out.push(call(
            "format",
            vec![
                "&mut out".into(),
                name.clone(),
                str_value(recv, f, a),
                format!("{CHECK}::{check}"),
                literal(must),
            ],
        ));
    }
    if nested_gen {
        let nested_call = |value: &str| {
            call(
                "nested",
                vec![
                    "&mut out".into(),
                    name.clone(),
                    format!("{value}.validate()"),
                ],
            )
        };
        match a {
            Access::Plain => out.push(nested_call(&m)),
            Access::Opt => {
                out.push(Stmt::Block(
                    format!("if let Some(value) = &{m} {{"),
                    vec![nested_call("value")],
                ));
            }
            Access::Tri => out.push(Stmt::Block(
                format!("if let Some(value) = {WIRE}::set(&{m}) {{"),
                vec![nested_call("value")],
            )),
        }
    } else if let Some(p) = nested_provided {
        let fn_name = provided_validate_fn_name(plan, p);
        let nested_call = |value: &str| {
            call(
                "nested",
                vec![
                    "&mut out".into(),
                    name.clone(),
                    format!("{fn_name}({value})"),
                ],
            )
        };
        match a {
            Access::Plain => out.push(nested_call(&format!("&{m}"))),
            Access::Opt => {
                out.push(Stmt::Block(
                    format!("if let Some(value) = &{m} {{"),
                    vec![nested_call("value")],
                ));
            }
            Access::Tri => out.push(Stmt::Block(
                format!("if let Some(value) = {WIRE}::set(&{m}) {{"),
                vec![nested_call("value")],
            )),
        }
    } else if let Some(p) = map_provided {
        let fn_name = provided_validate_fn_name(plan, p);
        let each = |entries: &str| {
            Stmt::Block(
                format!("for (key, value) in {entries} {{"),
                vec![
                    Stmt::Line(text(format!(
                        "let prefix = format!(\"{}.{{key}}\");",
                        f.wire
                    ))),
                    call(
                        "nested",
                        vec![
                            "&mut out".into(),
                            "&prefix".into(),
                            format!("{fn_name}(value)"),
                        ],
                    ),
                ],
            )
        };
        match a {
            Access::Plain => out.push(each(&format!("{m}.iter()"))),
            Access::Opt => out.push(Stmt::Block(
                format!("if let Some(map) = &{m} {{"),
                vec![each("map.iter()")],
            )),
            Access::Tri => out.push(Stmt::Block(
                format!("if let Some(map) = {WIRE}::set(&{m}) {{"),
                vec![each("map.iter()")],
            )),
        }
    }
}

/// `Option<X>` of a create member, where `X` is the type its comparison class compares.
fn operand_field(recv: &str, f: &FieldPlan, a: Access, class: Class) -> String {
    let m = member(recv, f);
    let plain = a == Access::Plain;
    let mapped = |map: &str, direct: &str| {
        if plain {
            format!("Some({direct})")
        } else {
            format!("{m}.map({map})")
        }
    };
    match class {
        Class::Int if f.kind == Kind::Int => mapped("i64::from", &format!("i64::from({m})")),
        Class::Int => copy_value(recv, f, a),
        Class::Float => match f.kind {
            Kind::Double => copy_value(recv, f, a),
            Kind::Float | Kind::Int => mapped("f64::from", &format!("f64::from({m})")),
            _ => mapped("|v| v as f64", &format!("{m} as f64")),
        },
        Class::Decimal => {
            let decimal = format!("{WIRE}::Decimal");
            match f.kind {
                Kind::Decimal => clone_value(recv, f, a),
                Kind::Int => mapped(
                    &format!("|v| {decimal}::from(i64::from(v))"),
                    &format!("{decimal}::from(i64::from({m}))"),
                ),
                Kind::Long | Kind::Currency => mapped(
                    &format!("{decimal}::from"),
                    &format!("{decimal}::from({m})"),
                ),
                Kind::Float if plain => format!("{decimal}::from_f64(f64::from({m}))"),
                Kind::Float => format!("{m}.and_then(|v| {decimal}::from_f64(f64::from(v)))"),
                _ if plain => format!("{decimal}::from_f64({m})"),
                _ => format!("{m}.and_then({decimal}::from_f64)"),
            }
        }
        Class::Text => str_value(recv, f, a),
        Class::Time => format!("{CHECK}::time_key({})", str_value(recv, f, a)),
        Class::Instant => format!("{CHECK}::instant_key({})", str_value(recv, f, a)),
        Class::Duration | Class::Bool => copy_value(recv, f, a),
        Class::Symbol => mapped("|v| v.as_str()", &format!("{m}.as_str()")),
        Class::Uuid if plain => format!("Some({m}.to_ascii_lowercase())"),
        Class::Uuid => format!("{m}.as_deref().map(|v| v.to_ascii_lowercase())"),
        Class::Address if plain => format!("Some({m}.to_string())"),
        Class::Address => format!("{m}.as_ref().map(|v| v.to_string())"),
    }
}

fn operand_literal(lit: &Literal, class: Class) -> String {
    match (lit, class) {
        (Literal::Bool(b), _) => format!("Some({b})"),
        (Literal::Int(n), _) => format!("Some({n})"),
        (Literal::Float(v), _) => format!("Some({v:?})"),
        (Literal::Decimal(t), _) => format!("{WIRE}::Decimal::parse({}).ok()", literal(t)),
        (Literal::Duration(n), _) => format!("Some({WIRE}::Duration::from_nanos({n}))"),
        (Literal::Str(s), Class::Time) => format!("{CHECK}::time_key(Some({}))", literal(s)),
        (Literal::Str(s), Class::Instant) => {
            format!("{CHECK}::instant_key(Some({}))", literal(s))
        }
        (Literal::Str(s), Class::Uuid | Class::Address) => {
            format!("Some({}.to_string())", literal(s))
        }
        (Literal::Str(s), _) => format!("Some({})", literal(s)),
    }
}

fn operand(recv: &str, fields: &[FieldPlan], shape: Shape, op: &Operand, class: Class) -> String {
    match op {
        Operand::Field(i) => {
            let f = &fields[*i];
            operand_field(recv, f, access(f, shape), class)
        }
        Operand::Value(lit) => operand_literal(lit, class),
        Operand::Coalesce(parts) => {
            let mut parts = parts.iter().map(|p| operand(recv, fields, shape, p, class));
            let first = parts.next().unwrap_or_else(|| "None".to_string());
            parts.fold(first, |acc, next| format!("{acc}.or({next})"))
        }
    }
}

/// Whether a member is present, as a `bool` expression.
fn present(recv: &str, f: &FieldPlan, shape: Shape) -> String {
    match access(f, shape) {
        Access::Plain => "true".to_string(),
        _ => format!("{}.is_some()", member(recv, f)),
    }
}

/// Whether an operand holds nothing, as a `bool` expression.
fn absent(recv: &str, fields: &[FieldPlan], shape: Shape, op: &Operand) -> String {
    match op {
        Operand::Field(i) => match access(&fields[*i], shape) {
            Access::Plain => "false".to_string(),
            _ => format!("{}.is_none()", member(recv, &fields[*i])),
        },
        Operand::Value(_) => "false".to_string(),
        Operand::Coalesce(parts) => parts
            .iter()
            .map(|p| absent(recv, fields, shape, p))
            .collect::<Vec<_>>()
            .join(" && "),
    }
}

/// The check that compares two bound names, as a function of the support crate and its
/// arguments. The arguments are always names, so the call fits one line.
fn comparison(op: CmpOp, class: Class, left: &str, right: &str) -> (&'static str, Vec<String>) {
    let operands = vec![left.to_string(), right.to_string()];
    if class.is_ordered() {
        let op = format!("{CHECK}::Op::{}", op.variant());
        return ("compare", operands.into_iter().chain([op]).collect());
    }
    (if op == CmpOp::Ne { "differ" } else { "same" }, operands)
}

/// `let name = value;`
fn set(name: &str, value: String) -> Stmt {
    Stmt::Line(text(format!("let {name} = {value};")))
}

/// How many verdicts one `all` or `any` call takes, so its line always fits.
const VERDICTS_PER_CALL: usize = 6;

/// Lowers a condition to statements and returns the name its verdict is bound to. Every
/// part gets a name of its own, so no line outgrows the width however deep the condition.
fn condition(
    recv: &str,
    fields: &[FieldPlan],
    shape: Shape,
    c: &Cond,
    n: &mut usize,
    out: &mut Vec<Stmt>,
) -> String {
    let mut fresh = |prefix: &str| {
        *n += 1;
        format!("{prefix}{n}")
    };
    match c {
        Cond::Compare {
            op,
            class,
            left,
            right,
        } => {
            let (l, r, name) = (fresh("l"), fresh("r"), fresh("c"));
            out.push(set(&l, operand(recv, fields, shape, left, *class)));
            out.push(set(&r, operand(recv, fields, shape, right, *class)));
            let (function, args) = comparison(*op, *class, &l, &r);
            out.push(bind(&name, function, args));
            name
        }
        Cond::IsNull(op) => {
            let name = fresh("c");
            out.push(set(
                &name,
                format!("Some({})", absent(recv, fields, shape, op)),
            ));
            name
        }
        Cond::IsNotNull(op) => {
            let name = fresh("c");
            out.push(set(
                &name,
                format!("Some(!({}))", absent(recv, fields, shape, op)),
            ));
            name
        }
        Cond::Not(inner) => {
            let arg = condition(recv, fields, shape, inner, n, out);
            let name = {
                *n += 1;
                format!("c{n}")
            };
            out.push(bind(&name, "not", vec![arg]));
            name
        }
        Cond::All(parts) | Cond::Any(parts) => {
            let function = if matches!(c, Cond::All(_)) {
                "all"
            } else {
                "any"
            };
            let mut names: Vec<String> = parts
                .iter()
                .map(|p| condition(recv, fields, shape, p, n, out))
                .collect();
            // Both are associative, so a long list is folded a few verdicts at a time.
            loop {
                let mut folded = Vec::new();
                for group in names.chunks(VERDICTS_PER_CALL) {
                    *n += 1;
                    let name = format!("c{n}");
                    out.push(set(
                        &name,
                        format!("{CHECK}::{function}(&[{}])", group.join(", ")),
                    ));
                    folded.push(name);
                }
                if folded.len() == 1 {
                    return folded.remove(0);
                }
                names = folded;
            }
        }
    }
}

/// The check of one rule across the members of a create body (or provided value object).
fn cross_check(
    recv: &str,
    fields: &[FieldPlan],
    shape: Shape,
    rule: &CrossRule,
    n: &mut usize,
    out: &mut Vec<Stmt>,
) {
    let applies = match &rule.condition {
        Some(c) => condition(recv, fields, shape, c, n, out),
        None => "Some(true)".to_string(),
    };
    let gate = |when: usize, class: Class, equals: &Literal, out: &mut Vec<Stmt>| {
        let wf = &fields[when];
        out.push(set(
            "when",
            operand_field(recv, wf, access(wf, shape), class),
        ));
        out.push(set("equals", operand_literal(equals, class)));
        out.push(bind("gate", "same", vec!["when".into(), "equals".into()]));
    };
    let presence = |indices: &[usize]| {
        let each: Vec<String> = indices
            .iter()
            .map(|&i| present(recv, &fields[i], shape))
            .collect();
        Stmt::Assign("let present =".to_string(), list("[", each, "];"))
    };
    let (subject, constant) = match &rule.kind {
        CrossKind::Comparison {
            left,
            op,
            right,
            class,
        } => {
            let lf = &fields[*left];
            let rf = &fields[*right];
            out.push(set(
                "left",
                operand_field(recv, lf, access(lf, shape), *class),
            ));
            out.push(set(
                "right",
                operand_field(recv, rf, access(rf, shape), *class),
            ));
            let (function, args) = comparison(*op, *class, "left", "right");
            out.push(bind("holds", function, args));
            (*left, "RULE_COMPARISON")
        }
        CrossKind::RequiredWhen {
            field,
            when,
            class,
            equals,
        } => {
            gate(*when, *class, equals, out);
            out.push(set("present", present(recv, &fields[*field], shape)));
            out.push(bind(
                "holds",
                "required_when",
                vec!["gate".into(), "present".into()],
            ));
            (*field, "RULE_REQUIRED_WHEN")
        }
        CrossKind::PresentIff {
            field,
            when,
            class,
            equals,
        } => {
            gate(*when, *class, equals, out);
            out.push(set("present", present(recv, &fields[*field], shape)));
            out.push(bind(
                "holds",
                "present_iff",
                vec!["gate".into(), "present".into()],
            ));
            (*field, "RULE_PRESENT_IFF")
        }
        CrossKind::AtLeastOne { fields: indices } => {
            out.push(presence(indices));
            out.push(bind("holds", "at_least_one", vec!["&present".into()]));
            (indices[0], "RULE_AT_LEAST_ONE")
        }
        CrossKind::ExactlyOne { fields: indices } => {
            out.push(presence(indices));
            out.push(bind("holds", "exactly_one", vec!["&present".into()]));
            (indices[0], "RULE_EXACTLY_ONE")
        }
    };
    out.push(call(
        "rule",
        vec![
            "&mut out".into(),
            literal(&fields[subject].wire),
            format!("{CHECK}::{constant}"),
            literal(&rule.name),
            applies,
            "holds".into(),
        ],
    ));
}

/// The shipped [`EntityParts::validate_item`].
pub fn validate_item(
    w: &mut CodeWriter,
    plan: &Plan,
    s: &StructPlan,
    shape: Shape,
    q: &Qualifier<'_>,
) {
    let name = match shape {
        Shape::Read => s.type_name.clone(),
        Shape::Create => s.create_name(),
        Shape::Patch => s.patch_name(),
    };
    let mut stmts = Vec::new();
    for f in s.fields.iter().filter(|f| in_shape(f, shape)) {
        member_checks(plan, "self", f, shape, access(f, shape), &mut stmts);
    }
    if shape == Shape::Create {
        let mut n = 0;
        for rule in &s.cross {
            cross_check("self", &s.fields, Shape::Create, rule, &mut n, &mut stmts);
        }
    }
    let vec = q.vec();
    w.block(format!("impl {name} {{"), |w| {
        w.line("/// Every rule of the model this value breaks; empty when it breaks none.");
        w.block(
            format!("pub fn validate(&self) -> {vec}<{VALIDATION}::Violation> {{"),
            |w| {
                if stmts.is_empty() {
                    w.line(format!("{vec}::new()"));
                } else {
                    w.line(format!("use {VALIDATION} as {CHECK};"));
                    w.line(format!("let mut out = {vec}::new();"));
                    write_stmts(w, stmts);
                    w.line("out");
                }
            },
        );
    });
}

/// Collect every `@provided` value object transitively referenced by `fields`, in first-seen order.
pub(crate) fn referenced_provided_vos<'a>(
    plan: &'a Plan,
    fields: &[FieldPlan],
) -> Vec<&'a ProvidedStructPlan> {
    let mut out: Vec<&'a ProvidedStructPlan> = Vec::new();
    let mut seen: HashSet<NodeId> = HashSet::new();
    let mut queue: Vec<&FieldPlan> = fields.iter().collect();
    while let Some(f) = queue.pop() {
        if matches!(f.kind, Kind::Object | Kind::Map)
            && let Some(t) = f.ty.type_ref()
            && let Some(p) = plan.provided_struct_of(t)
            && seen.insert(p.node)
        {
            out.push(p);
            queue.extend(p.fields.iter());
        }
    }
    out
}

/// Emit a private free validator for an externally-provided value object so model rules run
/// without requiring the external type to implement `.validate()`.
pub(crate) fn validate_provided_item(
    w: &mut CodeWriter,
    plan: &Plan,
    p: &ProvidedStructPlan,
    current: &str,
    q: &Qualifier<'_>,
) {
    let mut stmts = Vec::new();
    for f in &p.fields {
        member_checks(
            plan,
            "value",
            f,
            Shape::Read,
            access(f, Shape::Read),
            &mut stmts,
        );
    }
    let mut n = 0;
    for rule in &p.cross {
        cross_check("value", &p.fields, Shape::Read, rule, &mut n, &mut stmts);
    }
    let fn_name = provided_validate_fn_name(plan, p);
    let ty_path = p.type_ref.rust_path(current);
    let vec = q.vec();
    w.block(
        format!("fn {fn_name}(value: &{ty_path}) -> {vec}<{VALIDATION}::Violation> {{"),
        |w| {
            if stmts.is_empty() {
                w.line("let _ = value;");
                w.line(format!("{vec}::new()"));
            } else {
                w.line(format!("use {VALIDATION} as {CHECK};"));
                w.line(format!("let mut out = {vec}::new();"));
                write_stmts(w, stmts);
                w.line("out");
            }
        },
    );
}

/// The shipped [`EntityParts::struct_file`], through `parts`.
pub fn struct_file<P: EntityParts + ?Sized>(
    parts: &P,
    plan: &Plan,
    s: &StructPlan,
    current: &str,
    q: &Qualifier<'_>,
) -> Result<String, GenError> {
    let mut items = vec![item(|w| {
        parts.struct_item(w, plan, s, Shape::Read, current, q)
    })?];
    if s.is_entity {
        for shape in [Shape::Create, Shape::Patch] {
            items.push(item(|w| parts.struct_item(w, plan, s, shape, current, q))?);
            items.push(item(|w| parts.validate_item(w, plan, s, shape, q))?);
        }
    } else {
        items.push(item(|w| parts.validate_item(w, plan, s, Shape::Read, q))?);
    }
    for p in referenced_provided_vos(plan, &s.fields) {
        items.push(item(|w| validate_provided_item(w, plan, p, current, q))?);
    }
    for e in &s.enums {
        items.push(item(|w| parts.enum_item(w, e))?);
    }
    Ok(file(BANNER, &items))
}
