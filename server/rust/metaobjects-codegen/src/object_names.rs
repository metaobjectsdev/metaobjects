//! The `names` generator: the names of every object of the model, one crate per package
//! (ADR-0067 §4).
//!
//! Code that has to name an object (a timer, a log line, a loader lookup, a query written by
//! hand) names it through these constants. When the model renames the object, that code stops
//! compiling. For the package `acme::shipping` the generator writes:
//!
//! ```text
//! <out>/acme_shipping_names/Cargo.toml     the crate, with no dependency
//! <out>/acme_shipping_names/src/lib.rs     a module per object
//! ```
//!
//! Each object's module, called what its module in the model crate is called, holds `pub const`
//! items:
//!
//! - `shipment::NAME` and `shipment::FULL_NAME`, with `TYPE` and `SUB_TYPE`;
//! - `shipment::field::TRACKING_NUMBER`: each field's name in the model;
//! - for a stored object, `shipment::TABLE` (`VIEW` and so on by the source's kind, and `SCHEMA`
//!   when declared) and `shipment::column::TRACKING_NUMBER`: each column's name.
//!
//! An object no table holds (a value object, a report with no view) has no table and no column
//! module. Which objects are here and what each holds come from
//! [`metaobjects_codegen::layers::object_names`].
//!
//! Opt-in: it runs when the project's generator list names it.

use metaobjects_codegen::generator::{
    ERR_UNSUPPORTED, EmittedFile, GenContext, GenError, Generator,
};
use metaobjects_codegen::layers::object_names::{
    NameConst, NamesCrate, ObjectNames, names_crates_in,
};
use metaobjects_codegen::names::literal;
use metaobjects_codegen::plan::Plan;
use metaobjects_codegen::writer::{CodeWriter, Manifest, RUSTFMT_TOML, file, item, toml_string};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 1;

/// The line every generated Rust file starts with.
pub const BANNER: &str = concat!(
    "// ",
    metaobjects_codegen::emitted::generated_header!("names")
);

const MANIFEST_BANNER: &str = metaobjects_codegen::emitted::generated_header!("names");

const TYPE_OBJECT: &str = "object";

/// The names generator.
#[derive(Debug, Clone, Copy, Default)]
pub struct ObjectNamesGenerator;

impl Generator for ObjectNamesGenerator {
    fn name(&self) -> &str {
        "names"
    }

    fn identity(&self) -> String {
        format!("names:{FORMAT}")
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        self.render(ctx)
    }
}

impl ObjectNamesParts for ObjectNamesGenerator {}

/// The pieces of the names generator's output, one method each (ADR-0063 item 7). Each
/// default is the shipped piece: implement this for a generator of your own, override the
/// piece you want changed, and have its [`Generator::generate`] return `self.render(ctx)`
/// (the [`crate::entity::EntityParts`] example shows the shape). An override can call the
/// shipped piece, a public function of this module with the same name. Not a stability
/// contract: the methods may change in a minor release, and the CHANGELOG says when.
pub trait ObjectNamesParts {
    /// Every file: one names crate per package that holds an object.
    fn render(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        render(self, ctx)
    }

    /// A names crate's `Cargo.toml`.
    fn manifest(&self, name: &str, c: &NamesCrate) -> String {
        cargo_toml(name, c)
    }

    /// A names crate's `src/lib.rs`: a module per object.
    fn lib_file(&self, c: &NamesCrate) -> Result<String, GenError> {
        lib_file(self, c)
    }

    /// One object's module.
    fn object_module(&self, w: &mut CodeWriter, o: &ObjectNames) {
        object_module(w, o);
    }
}

/// The shipped [`ObjectNamesParts::render`], through `parts`.
pub fn render<P: ObjectNamesParts + ?Sized>(
    parts: &P,
    ctx: &GenContext<'_>,
) -> Result<Vec<EmittedFile>, GenError> {
    let mut files = Vec::new();
    for (name, c) in names_crates_in(ctx, &Plan::of(ctx)?)? {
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
    }
    Ok(files)
}

// ---- emit ----------------------------------------------------------------------------------

/// The shipped [`ObjectNamesParts::manifest`].
pub fn cargo_toml(name: &str, c: &NamesCrate) -> String {
    let mut m = Manifest::generated_crate(MANIFEST_BANNER, name);
    let package = if c.package.is_empty() {
        "the model's"
    } else {
        c.package.as_str()
    };
    m.entry(
        "description",
        &toml_string(&format!(
            "The names of the objects, fields, tables and columns of the MetaObjects package {package}."
        )),
    );
    m.finish()
}

fn wrap(e: impl std::fmt::Display) -> GenError {
    GenError::new(ERR_UNSUPPORTED, e.to_string())
}

/// The shipped [`ObjectNamesParts::lib_file`], through `parts`.
pub fn lib_file<P: ObjectNamesParts + ?Sized>(
    parts: &P,
    c: &NamesCrate,
) -> Result<String, GenError> {
    let mut items = vec![
        item(|w| {
            if c.package.is_empty() {
                w.line("//! The names of the MetaObjects model that declares no package.");
            } else {
                w.line(format!(
                    "//! The names of the MetaObjects package `{}`.",
                    c.package
                ));
            }
            w.line("//!");
            w.line("//! Name an object, a field, a table or a column through these constants, and code");
            w.line("//! that names one the model renamed or removed stops compiling.");
        })
        .map_err(wrap)?,
    ];
    for o in &c.objects {
        items.push(item(|w| parts.object_module(w, o)).map_err(wrap)?);
    }
    Ok(file(BANNER, &items))
}

fn constant(w: &mut CodeWriter, ident: &str, value: &str) {
    w.assign(
        &format!("pub const {ident}: &str ="),
        format!("{};", literal(value)),
    );
}

fn constants(w: &mut CodeWriter, doc: &str, module: &str, names: &[NameConst]) {
    if names.is_empty() {
        return;
    }
    w.blank().doc(doc);
    w.block(format!("pub mod {module} {{"), |w| {
        for n in names {
            constant(w, &n.ident, &n.value);
        }
    });
}

/// The shipped [`ObjectNamesParts::object_module`].
pub fn object_module(w: &mut CodeWriter, o: &ObjectNames) {
    w.doc(&format!("The names of `{}`.", o.full_name));
    w.block(format!("pub mod {} {{", o.module), |w| {
        constant(w, "TYPE", TYPE_OBJECT);
        constant(w, "SUB_TYPE", &o.sub_type);
        w.doc("Short name: unique inside its package; what the object manager takes.");
        constant(w, "NAME", &o.name);
        w.doc("Full name: package and name, unique in the whole model; what timers, logs and loader lookups take.");
        constant(w, "FULL_NAME", &o.full_name);
        for s in &o.sources {
            constant(w, &s.ident, &s.value);
        }
        constants(w, "Each field's name in the model.", "field", &o.fields);
        constants(w, "Each column's name in the database.", "column", &o.columns);
    });
}
