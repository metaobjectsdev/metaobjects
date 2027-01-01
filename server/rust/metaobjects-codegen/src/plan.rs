//! The read model the Rust generators share: what the loaded metadata means for Rust output.
//!
//! A generator turns a [`Plan`] into text and decides nothing about the model itself. The
//! plan answers, once and for every generator: which objects become types, which crate a
//! package becomes, what each field's Rust type is, which members a create or a patch body
//! carries, which rules a value must pass, and where an entity is served. `entity`, `client`
//! and `commands` therefore agree by construction, and an owned copy of any of them
//! (`cargo meta eject`) reads the same plan the shipped one does.
//!
//! Everything here reads EFFECTIVE metadata (ADR-0039): a field, validator or attribute
//! inherited through `extends` counts. The few own-only reads carry a comment saying why.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use metaobjects::collection::Collection;
use metaobjects::default_expression::has_starting_value;
use metaobjects::groups::{
    GROUP_NAME_CREATE, GROUP_NAME_UPDATE, GROUP_SUBTYPE_VIEWS, TYPE_GROUP, group_views,
};
use metaobjects::naming::{
    NamingCtx, NamingRegistry, collection_segment, emits_instance_artifacts, is_tph_subtype,
    primary_rdb_source, source_effective_kind, source_is_read_only, source_role,
};
use metaobjects::node::{NodeId, PACKAGE_SEP, Tree};
use metaobjects::report_shape::report_shape;
use metaobjects::validate::util::{ObjectIndex, ops_for_field, ops_for_subtype};
use serde_json::Value;

use crate::emitted::pattern::Pattern;
use crate::emitted::wire::Duration;
use crate::generator::{
    ERR_CRATE_CYCLE, ERR_NAME_COLLISION, ERR_UNSUPPORTED, GenContext, GenError,
};
use crate::generator_list::{GENERATOR_LIST_FILE, PROVIDED_PACKAGES_KEY, ProvidedPackages};
use crate::names::{crate_name, field_ident, module_name, pascal, type_ident};
use crate::sent_secrets::is_credential;
use crate::writer::sibling_dep;

/// The crate every generated model crate takes its wire types and checks from.
pub const SUPPORT_CRATE: &str = "meta_support";
/// The crate every generated client crate takes its transport from.
pub const CLIENT_CRATE: &str = "meta_client";
/// The crate every generated command crate takes its helpers from.
pub const CLI_CRATE: &str = "meta_cli";
/// The crate every generated contract crate takes the wire error contract from.
pub const CONTRACT_CRATE: &str = "meta_contract";
/// The suffix of the client crate of a package: `shop` is served by `shop_client`.
pub const CLIENT_SUFFIX: &str = "_client";
/// The shared data-access crate the `repository` generator's store crates use.
pub const STORE_CRATE: &str = "meta_store";
/// The suffix of the store crate of a package: `shop`'s repositories are in `shop_store`.
pub const STORE_SUFFIX: &str = "_store";
/// The suffix of the command crate of a package: `shop` is driven by `shop_cli`.
pub const CLI_SUFFIX: &str = "_cli";
/// The suffix of a package's contract crate: `shop`'s operations are in `shop_contract`.
pub const CONTRACT_SUFFIX: &str = "_contract";
/// The crate every service crate uses.
pub const SERVICE_CRATE: &str = "meta_service";
/// The suffix of a package's service crate: `shop`'s service is `shop_service`.
pub const SERVICE_SUFFIX: &str = "_service";
/// The crate every transport crate uses.
pub const HTTP_CRATE: &str = "meta_http";
/// The suffix of a package's transport crate: `shop`'s routes are in `shop_http`.
pub const HTTP_SUFFIX: &str = "_http";
/// The crate the `security-tests` generator writes.
pub const SECURITY_TESTS_CRATE: &str = "meta_security_tests";

// ---- metamodel names -------------------------------------------------------------------

const TYPE_OBJECT: &str = "object";
const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_VALIDATOR: &str = "validator";
const TYPE_ORIGIN: &str = "origin";
const TYPE_RELATIONSHIP: &str = "relationship";
const OBJECT_ENTITY: &str = "entity";
const OBJECT_VALUE: &str = "value";
const OBJECT_PROJECTION: &str = "projection";
const OBJECT_REPORT: &str = "report";
const TYPE_SOURCE: &str = "source";
const TYPE_TEMPLATE: &str = "template";
const SOURCE_KIND_VIEW: &str = "view";
const SOURCE_ROLE_PRIMARY: &str = "primary";
const IDENTITY_PRIMARY: &str = "primary";
const IDENTITY_REFERENCE: &str = "reference";
const ATTR_DESCRIPTION: &str = "description";
const ATTR_VALUES: &str = "values";
const ATTR_INT_VALUE_MAP: &str = "intValueMap";
const ATTR_PROVIDED: &str = "provided";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_PARAMETER_REF: &str = "parameterRef";
const ATTR_PAYLOAD_REF: &str = "payloadRef";
const ATTR_RESPONSE_REF: &str = "responseRef";
const ATTR_VALUE_TYPE: &str = "valueType";
const ATTR_REQUIRED: &str = "required";
const ATTR_FORM_EXCLUDE: &str = "formExclude";
const ATTR_FIELDS: &str = "fields";
const ATTR_GENERATION: &str = "generation";
const ATTR_MUTABILITY: &str = "mutability";
const ATTR_AUTO_SET: &str = "autoSet";
const ATTR_LENIENT: &str = "lenient";
const ATTR_LOCAL_TIME: &str = "localTime";
const ATTR_MAX_LENGTH: &str = "maxLength";
const ATTR_PRECISION: &str = "precision";
const ATTR_SCALE: &str = "scale";
const ATTR_STRING_FORMAT: &str = "stringFormat";
const ATTR_FILTERABLE: &str = "filterable";
const ATTR_SORTABLE: &str = "sortable";
const ATTR_DISCRIMINATOR: &str = "discriminator";
const ATTR_DISCRIMINATOR_VALUE: &str = "discriminatorValue";
const ATTR_CARDINALITY: &str = "cardinality";
const ATTR_THROUGH: &str = "through";
const ATTR_REFERENCES: &str = "references";
const ATTR_SOURCE_REF_FIELD: &str = "sourceRefField";
const ATTR_MIN: &str = "min";
const ATTR_MAX: &str = "max";
const ATTR_PATTERN: &str = "pattern";
const ATTR_LEFT: &str = "left";
const ATTR_RIGHT: &str = "right";
const ATTR_OP: &str = "op";
const ATTR_FIELD: &str = "field";
const ATTR_WHEN: &str = "when";
const ATTR_EQUALS: &str = "equals";
const ATTR_CONDITION: &str = "condition";
const GENERATED_KEYS: &[&str] = &["increment", "uuid"];
const MUTABILITY_READ_ONLY: &str = "readOnly";
const MUTABILITY_WRITE_ONCE: &str = "writeOnce";
const CARDINALITY_MANY: &str = "many";
const FORMAT_HOSTNAME: &str = "hostname";
const FORMAT_EMAIL: &str = "email";

// ---- types -----------------------------------------------------------------------------

/// A generated or externally-provided type and the crate (and optional module) that declares it.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct TypeRef {
    /// Cargo package/crate name (e.g. `"acme_shop"` or `"my-money"`).
    pub crate_name: String,
    /// Optional Rust module path inside the crate (e.g. `"domain::money"`). `None` for generated crates.
    pub module: Option<String>,
    pub type_name: String,
    /// The `@provided` declaration this type is, when it is one.
    pub provided: Option<NodeId>,
}

impl TypeRef {
    pub fn generated(crate_name: String, type_name: String) -> Self {
        Self {
            crate_name,
            module: None,
            type_name,
            provided: None,
        }
    }

    /// The Rust crate identifier (`my-money` -> `my_money`).
    pub fn rust_crate_ident(&self) -> String {
        self.crate_name.replace('-', "_")
    }

    /// The module path to `use` this type from (`acme_shop` or `my_money::domain::money`).
    pub fn use_module_path(&self) -> String {
        let ident = self.rust_crate_ident();
        match &self.module {
            Some(m) if !m.is_empty() => format!("{ident}::{m}"),
            _ => ident,
        }
    }

    /// The full Rust type path from within `current` crate (`crate::T` when same generated crate).
    pub fn rust_path(&self, current: &str) -> String {
        if self.crate_name == current && self.module.is_none() {
            format!("crate::{}", self.type_name)
        } else {
            format!("{}::{}", self.use_module_path(), self.type_name)
        }
    }

    /// The full Rust type path from another crate.
    pub fn external_rust_path(&self) -> String {
        format!("{}::{}", self.use_module_path(), self.type_name)
    }
}

/// The Rust type of one value of a field (before `Vec`, `Box` and `Option`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ty {
    Str,
    Prim(&'static str),
    /// `std::net::IpAddr`.
    Ip,
    /// The support crate's exact decimal.
    Decimal,
    /// The support crate's ISO-8601 duration.
    Duration,
    Ref(TypeRef),
    Map(Box<Ty>),
}

impl Ty {
    /// The generated type this is, or a map of.
    pub fn type_ref(&self) -> Option<&TypeRef> {
        match self {
            Ty::Ref(r) => Some(r),
            Ty::Map(inner) => inner.type_ref(),
            _ => None,
        }
    }

    /// Whether this type is `f32` or a map of `f32`, so a field of it serializes with
    /// `meta_support::wire::float`.
    pub fn has_float(&self) -> bool {
        match self {
            Ty::Prim("f32") => true,
            Ty::Map(inner) => inner.has_float(),
            _ => false,
        }
    }
}

/// What a field holds, by its metamodel subtype.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    String,
    Int,
    Long,
    Currency,
    Double,
    Float,
    Boolean,
    Decimal,
    Date,
    Time,
    Timestamp,
    Uuid,
    Uri,
    Inet,
    Duration,
    Enum,
    Object,
    Map,
}

impl Kind {
    fn of(sub_type: &str) -> Option<Kind> {
        Some(match sub_type {
            "string" => Kind::String,
            "int" => Kind::Int,
            "long" => Kind::Long,
            "currency" => Kind::Currency,
            "double" => Kind::Double,
            "float" => Kind::Float,
            "boolean" => Kind::Boolean,
            "decimal" => Kind::Decimal,
            "date" => Kind::Date,
            "time" => Kind::Time,
            "timestamp" => Kind::Timestamp,
            "uuid" => Kind::Uuid,
            "uri" => Kind::Uri,
            "inet" => Kind::Inet,
            "duration" => Kind::Duration,
            "enum" => Kind::Enum,
            "object" => Kind::Object,
            "map" => Kind::Map,
            _ => return None,
        })
    }

    pub fn is_integer(self) -> bool {
        matches!(self, Kind::Int | Kind::Long | Kind::Currency)
    }

    pub fn is_float(self) -> bool {
        matches!(self, Kind::Double | Kind::Float)
    }

    pub fn is_numeric(self) -> bool {
        self.is_integer() || self.is_float() || self == Kind::Decimal
    }

    /// Kinds with an order of their own (numbers aside).
    fn is_ordered(self) -> bool {
        matches!(
            self,
            Kind::String | Kind::Date | Kind::Time | Kind::Timestamp | Kind::Duration
        )
    }

    /// Kinds two values of which can only be equal or not.
    fn is_equality_only(self) -> bool {
        matches!(
            self,
            Kind::Boolean | Kind::Enum | Kind::Uuid | Kind::Uri | Kind::Inet
        )
    }
}

/// The form a string must be in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Hostname,
    Email,
    AbsoluteUri,
    Uuid,
    Date,
    Time,
    Timestamp,
}

/// The rules one field's value must pass. A bound is the number as the model wrote it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Rules {
    pub min_len: Option<u64>,
    pub max_len: Option<u64>,
    pub min: Option<serde_json::Number>,
    pub max: Option<serde_json::Number>,
    pub min_items: Option<u64>,
    pub max_items: Option<u64>,
    /// The digits a decimal's column holds, and how many of them come after the point
    /// (`@precision` and `@scale`, 0 when the model names none). Each item of an array.
    pub digits: Option<(u64, u64)>,
    /// The first `validator.regex` pattern, which the value must match in full.
    pub pattern: Option<String>,
    /// Any additional `validator.regex` patterns (for example from a view validator on top of a field regex).
    pub extra_patterns: Vec<String>,
    pub format: Option<Format>,
    /// The symbols a text member must be one of. Set only for an inline enum of a
    /// `@provided` value object; a generated enum type holds its own members.
    pub one_of: Vec<String>,
}

/// Whether a body carries a member, and whether it must.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presence {
    /// The member is not part of the body.
    Absent,
    Required,
    Optional,
}

#[derive(Debug, Clone)]
pub struct Member {
    pub variant: String,
    pub wire: String,
}

#[derive(Debug, Clone)]
pub struct EnumPlan {
    pub type_name: String,
    pub doc: Option<String>,
    pub members: Vec<Member>,
}

#[derive(Debug, Clone)]
pub struct FieldPlan {
    pub node: NodeId,
    /// The member's name on the wire, which is its name in the model.
    pub wire: String,
    pub ident: String,
    pub ty: Ty,
    pub kind: Kind,
    pub array: bool,
    /// Whether the member of the READ type is an `Option`.
    pub optional: bool,
    pub boxed: bool,
    pub doc: Option<String>,
    pub required: bool,
    /// A member of the primary identity.
    pub primary: bool,
    /// A credential (the field carries `@secret: true` or has a `view.password`): an API never returns it, so a row
    /// read back has no such member.
    pub credential: bool,
    pub local_time: bool,
    /// Whether the create body carries the member.
    pub create: Presence,
    /// Whether the patch body carries the member (always optionally).
    pub patch: bool,
    /// Whether an explicit `null` in a patch body is refused (`!optional`, or the update view
    /// carries `validator.required`).
    pub patch_not_null: bool,
    /// The rules of a value. For an array these hold only the item-count bounds.
    pub rules: Rules,
    /// The rules of a value on create (field rules folded with active `create` view validators).
    pub create_rules: Rules,
    /// The rules of a value on patch (field rules folded with active `update` view validators).
    pub patch_rules: Rules,
    /// The filter operators a list request may use on the member; empty unless the model
    /// marks it `@filterable`.
    pub filter_ops: Vec<&'static str>,
    pub sortable: bool,
}

impl FieldPlan {
    /// The identifier without its `r#` keyword escape.
    pub fn bare_ident(&self) -> &str {
        self.ident.strip_prefix("r#").unwrap_or(&self.ident)
    }
}

/// One of the six comparisons.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmpOp {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
}

impl CmpOp {
    fn of(name: &str) -> Option<CmpOp> {
        Some(match name {
            "eq" => CmpOp::Eq,
            "ne" => CmpOp::Ne,
            "gt" => CmpOp::Gt,
            "gte" => CmpOp::Gte,
            "lt" => CmpOp::Lt,
            "lte" => CmpOp::Lte,
            _ => return None,
        })
    }

    /// The variant of the support crate's `Op`.
    pub fn variant(self) -> &'static str {
        match self {
            CmpOp::Eq => "Eq",
            CmpOp::Ne => "Ne",
            CmpOp::Gt => "Gt",
            CmpOp::Gte => "Gte",
            CmpOp::Lt => "Lt",
            CmpOp::Lte => "Lte",
        }
    }

    pub fn is_equality(self) -> bool {
        matches!(self, CmpOp::Eq | CmpOp::Ne)
    }
}

/// How the two sides of a comparison are brought to one comparable type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Class {
    /// `i64`.
    Int,
    /// `f64`.
    Float,
    /// The support crate's `Decimal`.
    Decimal,
    /// `&str`, compared as text. An ISO date orders as its text does.
    Text,
    /// A time of day, by the support crate's `time_key`.
    Time,
    /// A timestamp, by the support crate's `instant_key`.
    Instant,
    /// The support crate's `Duration`.
    Duration,
    Bool,
    /// An enum member, by its wire spelling.
    Symbol,
    /// A UUID, compared without regard to case.
    Uuid,
    /// An address, compared as text.
    Address,
}

impl Class {
    /// Whether values of the class have an order, so all six operators apply.
    pub fn is_ordered(self) -> bool {
        !matches!(
            self,
            Class::Bool | Class::Symbol | Class::Uuid | Class::Address
        )
    }
}

/// A constant in a rule, already checked against the class it is compared in.
#[derive(Debug, Clone, PartialEq)]
pub enum Literal {
    Bool(bool),
    Int(i64),
    Float(f64),
    /// A decimal's canonical text.
    Decimal(String),
    Str(String),
    /// A duration in nanoseconds.
    Duration(i128),
}

/// A value a condition reads.
#[derive(Debug, Clone, PartialEq)]
pub enum Operand {
    /// The member at this index of the struct's fields.
    Field(usize),
    Value(Literal),
    /// The first operand that is present.
    Coalesce(Vec<Operand>),
}

/// A rule's `@condition`, three-valued: an absent member makes a comparison unknown.
#[derive(Debug, Clone, PartialEq)]
pub enum Cond {
    Compare {
        op: CmpOp,
        class: Class,
        left: Operand,
        right: Operand,
    },
    IsNull(Operand),
    IsNotNull(Operand),
    Not(Box<Cond>),
    All(Vec<Cond>),
    Any(Vec<Cond>),
}

#[derive(Debug, Clone, PartialEq)]
pub enum CrossKind {
    /// Violated only when both members are present and the comparison is false.
    Comparison {
        left: usize,
        op: CmpOp,
        right: usize,
        class: Class,
    },
    /// `field` must be present when `when` equals the literal.
    RequiredWhen {
        field: usize,
        when: usize,
        class: Class,
        equals: Literal,
    },
    /// `field` is present exactly when `when` equals the literal.
    PresentIff {
        field: usize,
        when: usize,
        class: Class,
        equals: Literal,
    },
    AtLeastOne {
        fields: Vec<usize>,
    },
    ExactlyOne {
        fields: Vec<usize>,
    },
}

/// A rule across the members of one create body.
#[derive(Debug, Clone, PartialEq)]
pub struct CrossRule {
    pub name: String,
    pub kind: CrossKind,
    /// The rule applies only when this holds.
    pub condition: Option<Cond>,
}

/// A many-to-many navigation: `GET /<segment>/{id}/<name>`.
#[derive(Debug, Clone)]
pub struct Traversal {
    pub name: String,
    /// The index of the target struct.
    pub target: usize,
}

/// Where an entity is served.
#[derive(Debug, Clone)]
pub struct Route {
    /// The path under the API root, without a leading slash: `orders`, `vehicles/bridge`.
    pub path: String,
    /// A view-backed entity answers reads only.
    pub read_only: bool,
    /// ADR-0074: `@appendOnly: true` (direct, inherited, or shared-table) — insert stays, update/delete omitted.
    pub append_only: bool,
    /// The index of the single primary-key field the `/{id}` routes take, when there is one
    /// and it is text or a whole number. An entity with any other key is listed and created,
    /// and not read, changed or deleted by key.
    pub key: Option<usize>,
    pub traversals: Vec<Traversal>,
}

#[derive(Debug, Clone)]
pub struct StructPlan {
    pub node: NodeId,
    pub key: String,
    pub crate_name: String,
    pub type_name: String,
    /// The object's name in the model.
    pub name: String,
    pub doc: Option<String>,
    pub is_entity: bool,
    /// A served read (ADR-0028, FR-044 Plan 3): a concrete projection or report whose read
    /// source is a view. It is listed (and, with a single key, read by it) and never written.
    pub served_read: bool,
    /// An `object.report`: its fields are derived from its dimensions and measures (FR-044
    /// Table B), and each is the view's column of its own name.
    pub is_report: bool,
    /// An `object.value`: the one shape whose null members `wire.nullMembers` may leave out.
    pub is_value: bool,
    pub fields: Vec<FieldPlan>,
    pub enums: Vec<EnumPlan>,
    /// Rules across the members of the create body, each already lowered.
    pub cross: Vec<CrossRule>,
    /// Set for an entity a generated API serves.
    pub route: Option<Route>,
}

impl StructPlan {
    pub fn module(&self) -> String {
        module_name(&self.type_name)
    }

    pub fn create_name(&self) -> String {
        format!("{}Create", self.type_name)
    }

    pub fn patch_name(&self) -> String {
        format!("{}Patch", self.type_name)
    }

    /// Whether the object has a create body and a patch body: every entity does.
    pub fn has_inputs(&self) -> bool {
        self.is_entity
    }

    /// The name of the entity's client type, in its package's client crate.
    pub fn client_name(&self) -> String {
        format!("{}Client", self.type_name)
    }

    /// The name of the entity's list query type, in its package's client crate.
    pub fn query_name(&self) -> String {
        format!("{}Query", self.type_name)
    }

    /// The name of the enum of the entity's sortable fields, in its package's client crate.
    pub fn sort_name(&self) -> String {
        format!("{}Sort", self.type_name)
    }

    /// The fields a list request may sort on.
    pub fn sortable(&self) -> impl Iterator<Item = &FieldPlan> {
        self.fields
            .iter()
            .filter(|f| f.sortable && !f.array && !matches!(f.kind, Kind::Object | Kind::Map))
    }

    /// Whether a list request may sort at all.
    pub fn has_sort(&self) -> bool {
        self.sortable().next().is_some()
    }

    /// The fields a list request may filter on.
    pub fn filterable(&self) -> impl Iterator<Item = &FieldPlan> {
        self.fields
            .iter()
            .filter(|f| !f.filter_ops.is_empty() && !f.array)
    }
}

#[derive(Debug, Clone, Default)]
pub struct CratePlan {
    pub package: String,
    pub structs: Vec<usize>,
    pub shared_enums: Vec<(NodeId, EnumPlan)>,
    /// The model and external crates this one refers to.
    pub deps: BTreeSet<String>,
    /// Cargo dependency specifiers for external crates in `deps` (from `"providedPackages"`).
    /// Sibling generated crates are absent here and use `sibling_dep(dep)`.
    pub external_deps: BTreeMap<String, String>,
}

/// An externally-provided value object (`object.value @provided: true`) referenced by the model.
/// No struct or crate is emitted for it; its fields and rules stay planned so consuming structs
/// validate its members against the model.
#[derive(Debug, Clone)]
pub struct ProvidedStructPlan {
    pub node: NodeId,
    pub key: String,
    pub package: String,
    pub name: String,
    pub type_name: String,
    pub type_ref: TypeRef,
    pub fields: Vec<FieldPlan>,
    pub cross: Vec<CrossRule>,
}

/// True when `id` is an `object.value` explicitly marked `@provided: true` on its own declaration.
///
/// ADR-0039 sanctioned own: `@provided` is a declaration-layer provenance marker (like `abstract`)
/// and does not flow down an `extends` chain.
pub fn is_provided_value_object(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    n.type_name == TYPE_OBJECT
        && n.sub_type == OBJECT_VALUE
        && tree
            .own_attr(id, ATTR_PROVIDED)
            .and_then(|a| a.value.as_bool())
            == Some(true)
}

/// Claim `crate_name` for `pkg`: a crate still `fresh` takes the package, and a crate that
/// already holds members must have been claimed by the same one.
fn bind_package(
    c: &mut CratePlan,
    crate_name: &str,
    pkg: String,
    fresh: bool,
) -> Result<(), GenError> {
    if fresh {
        c.package = pkg;
    } else if c.package != pkg {
        return Err(GenError::new(
            ERR_NAME_COLLISION,
            format!(
                "the packages '{}' and '{}' both become the crate {}",
                c.package, pkg, crate_name
            ),
        ));
    }
    Ok(())
}

/// How the project wants members that hold nothing written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NullMembers {
    /// `"member": null`, which is what serde writes for a `None`.
    Emit,
    /// The member is left out.
    Omit,
}

#[derive(Debug, Clone)]
pub struct Plan {
    pub structs: Vec<StructPlan>,
    /// Externally-provided value objects referenced by the model.
    pub provided_structs: Vec<ProvidedStructPlan>,
    /// Model crates by name.
    pub crates: BTreeMap<String, CratePlan>,
    /// Cargo dependency specifiers for external crates (from `"providedPackages"`).
    pub external_deps: BTreeMap<String, String>,
    pub null_members: NullMembers,
    /// Non-fatal warnings recorded while planning (for example, skipped composite M:N routes).
    pub warnings: Vec<String>,
}

fn unsupported(msg: String) -> GenError {
    GenError::new(ERR_UNSUPPORTED, msg)
}

fn str_attr<'t>(tree: &'t Tree, id: NodeId, name: &str) -> Option<&'t str> {
    tree.attr(id, name).and_then(Value::as_str)
}

fn bool_attr(tree: &Tree, id: NodeId, name: &str) -> bool {
    tree.attr(id, name).and_then(Value::as_bool) == Some(true)
}

fn u64_attr(tree: &Tree, id: NodeId, name: &str) -> Option<u64> {
    tree.attr(id, name).and_then(Value::as_u64)
}

/// A names attribute, which the model may write as one name or as a list.
pub(crate) fn names_attr(tree: &Tree, id: NodeId, name: &str) -> Vec<String> {
    match tree.attr(id, name) {
        Some(Value::String(s)) => vec![s.clone()],
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    }
}

pub(crate) fn is_a(tree: &Tree, id: NodeId, type_name: &str, sub_type: &str) -> bool {
    let n = tree.node(id);
    n.type_name == type_name && n.sub_type == sub_type
}

fn enum_members(tree: &Tree, field: NodeId, what: &str) -> Result<Vec<String>, GenError> {
    let values = tree
        .attr(field, ATTR_VALUES)
        .and_then(Value::as_array)
        .ok_or_else(|| unsupported(format!("{what} is a field.enum with no @values")))?;
    Ok(values
        .iter()
        .map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_string))
        .collect())
}

fn plan_enum(
    type_name: &str,
    symbols: &[String],
    doc: Option<String>,
) -> Result<EnumPlan, GenError> {
    let mut seen: HashMap<String, &str> = HashMap::new();
    let mut members = Vec::with_capacity(symbols.len());
    for s in symbols {
        let variant = type_ident(s);
        if let Some(other) = seen.insert(variant.clone(), s) {
            return Err(GenError::new(
                ERR_NAME_COLLISION,
                format!(
                    "enum {type_name}: the members '{other}' and '{s}' both become the Rust variant {variant}"
                ),
            ));
        }
        members.push(Member {
            variant,
            wire: s.clone(),
        });
    }
    Ok(EnumPlan {
        type_name: type_name.to_string(),
        doc,
        members,
    })
}

/// The root-level abstract `field.enum` a field resolves to through `extends`, if any
/// (ADR-0026 Amendment 1; the walk the TypeScript `resolveSharedEnumDeclaration` makes).
fn shared_enum_declaration(tree: &Tree, root: NodeId, field: NodeId) -> Option<NodeId> {
    let mut seen = HashSet::new();
    let mut cur = Some(field);
    while let Some(n) = cur {
        let node = tree.node(n);
        if node.type_name != TYPE_FIELD || node.sub_type != "enum" || !seen.insert(n) {
            return None;
        }
        if node.is_abstract && node.parent == Some(root) {
            return Some(n);
        }
        // ADR-0039 sanctioned own: the question is whether THIS node redeclares the
        // vocabulary; a resolving read would see the inherited @values on every hop.
        if tree.own_attr(n, ATTR_VALUES).is_some() || tree.own_attr(n, ATTR_INT_VALUE_MAP).is_some()
        {
            return None;
        }
        cur = node.super_node;
    }
    None
}

fn scalar(kind: Kind, lenient: bool) -> Option<Ty> {
    Some(match kind {
        Kind::String | Kind::Date | Kind::Time | Kind::Timestamp | Kind::Uuid | Kind::Uri => {
            Ty::Str
        }
        Kind::Int => Ty::Prim("i32"),
        Kind::Long | Kind::Currency => Ty::Prim("i64"),
        Kind::Double => Ty::Prim("f64"),
        Kind::Float => Ty::Prim("f32"),
        Kind::Boolean => Ty::Prim("bool"),
        Kind::Decimal => Ty::Decimal,
        Kind::Duration => Ty::Duration,
        // A lenient address is whatever text was reported, so it has no parsed form.
        Kind::Inet if lenient => Ty::Str,
        Kind::Inet => Ty::Ip,
        Kind::Enum | Kind::Object | Kind::Map => return None,
    })
}

/// The struct an `@objectRef` binds to, resolved by the loader's own resolver: the package
/// that declared the attribute (up the `extends` chain) decides, and the first top-level
/// object it names wins, emitted or not.
fn bound_struct(
    index: &ObjectIndex,
    by_node: &HashMap<NodeId, usize>,
    tree: &Tree,
    node: NodeId,
) -> Option<usize> {
    index
        .ref_target(tree, node, ATTR_OBJECT_REF)
        .and_then(|t| by_node.get(&t).copied())
}

/// Two fields of one struct must not become one Rust field.
fn check_fields(owner: &str, fields: &[FieldPlan]) -> Result<(), GenError> {
    let mut seen: HashMap<&str, &str> = HashMap::new();
    for f in fields {
        let bare = f.bare_ident();
        if let Some(prev) = seen.insert(bare, &f.wire) {
            return Err(GenError::new(
                ERR_NAME_COLLISION,
                format!(
                    "{owner}: the fields '{prev}' and '{}' both become the Rust field {bare}. Rename one if the names are yours. If they come from an outside API, this version cannot hold both; leave one out.",
                    f.wire
                ),
            ));
        }
    }
    Ok(())
}

/// The field a TPH subtype's rows are told apart by: the `@discriminator` its base names.
fn request_key_field_names(
    tree: &Tree,
    root: NodeId,
    index: &ObjectIndex,
    entity: NodeId,
) -> HashSet<String> {
    let mut names = HashSet::new();
    if tree.node(entity).sub_type != OBJECT_ENTITY {
        return names;
    }
    for &c in tree.children(entity).iter() {
        if !is_a(tree, c, TYPE_IDENTITY, IDENTITY_PRIMARY) {
            continue;
        }
        let members = names_attr(tree, c, ATTR_FIELDS);
        if members.len() == 1 {
            names.insert(members[0].clone());
        }
    }
    for &source in tree.own_children(root) {
        if tree.node(source).type_name != TYPE_OBJECT {
            continue;
        }
        for &rel in tree.children(source).iter() {
            if tree.node(rel).type_name != TYPE_RELATIONSHIP {
                continue;
            }
            if str_attr(tree, rel, ATTR_CARDINALITY) != Some(CARDINALITY_MANY) {
                continue;
            }
            if tree.attr(rel, ATTR_THROUGH).is_some() {
                continue;
            }
            if index.ref_target(tree, rel, ATTR_OBJECT_REF) != Some(entity) {
                continue;
            }
            if let Some(fk) = resolve_inverse_fk_field(tree, index, source, rel, entity) {
                names.insert(fk);
            }
        }
    }
    names
}

fn resolve_inverse_fk_field(
    tree: &Tree,
    index: &ObjectIndex,
    source: NodeId,
    rel: NodeId,
    target: NodeId,
) -> Option<String> {
    let mut lineage = Vec::new();
    let mut cur = Some(source);
    while let Some(n) = cur {
        if lineage.contains(&n) {
            break;
        }
        lineage.push(n);
        cur = tree.node(n).super_node;
    }

    let candidates: Vec<(NodeId, String)> = tree
        .children(target)
        .iter()
        .copied()
        .filter(|&r| is_a(tree, r, TYPE_IDENTITY, IDENTITY_REFERENCE))
        .filter_map(|r| {
            let fields = names_attr(tree, r, ATTR_FIELDS);
            if fields.len() != 1 {
                return None;
            }
            let ref_obj = index.ref_target(tree, r, ATTR_REFERENCES)?;
            lineage.contains(&ref_obj).then(|| (r, fields[0].clone()))
        })
        .collect();
    if candidates.is_empty() {
        return None;
    }
    if candidates.len() == 1 {
        return Some(candidates[0].1.clone());
    }

    if let Some(declared) = str_attr(tree, rel, ATTR_SOURCE_REF_FIELD)
        && !declared.is_empty()
        && let Some((_, field)) = candidates.iter().find(|(_, f)| f == declared)
    {
        return Some(field.clone());
    }

    let wanted = tree.node(rel).name.to_ascii_lowercase();
    let paired: Vec<&(NodeId, String)> = candidates
        .iter()
        .filter(|(r, f)| reference_pairing_keys(&tree.node(*r).name, f).contains(&wanted))
        .collect();
    if paired.len() == 1 {
        return Some(paired[0].1.clone());
    }

    if let Some((_, field)) = candidates
        .iter()
        .find(|(r, _)| index.ref_target(tree, *r, ATTR_REFERENCES) == Some(source))
    {
        return Some(field.clone());
    }
    Some(candidates[0].1.clone())
}

fn reference_pairing_keys(ref_name: &str, fk_field: &str) -> HashSet<String> {
    const SUFFIXES: &[&str] = &["reference", "ref", "id", "key"];
    let mut keys = HashSet::new();
    for value in [ref_name, fk_field] {
        if value.is_empty() {
            continue;
        }
        let lower = value.to_ascii_lowercase();
        if let Some(stripped) = SUFFIXES.iter().find_map(|s| {
            (lower.len() > s.len())
                .then(|| lower.strip_suffix(s))
                .flatten()
        }) {
            keys.insert(stripped.to_string());
        }
        keys.insert(lower);
    }
    keys
}

/// The entity whose single-table hierarchy `obj` is part of, which is `obj` itself for the
/// hierarchy's base.
pub fn hierarchy_base(tree: &Tree, obj: NodeId) -> Option<NodeId> {
    let mut cur = Some(obj);
    let mut seen = Vec::new();
    while let Some(n) = cur {
        if seen.contains(&n) {
            break;
        }
        seen.push(n);
        // ADR-0039 sanctioned own: the level that declares `@discriminator` is the base.
        if tree
            .own_attr(n, ATTR_DISCRIMINATOR)
            .and_then(|a| a.value.as_str())
            .is_some_and(|s| !s.is_empty())
        {
            return Some(n);
        }
        cur = tree.node(n).super_node;
    }
    None
}

/// The name of each field `keep` selects on any entity sharing a single-table hierarchy with
/// `entity`; none for an entity that is part of no hierarchy.
fn hierarchy_names(
    tree: &Tree,
    root: NodeId,
    entity: NodeId,
    keep: &dyn Fn(NodeId) -> bool,
) -> BTreeSet<String> {
    let Some(base) = hierarchy_base(tree, entity) else {
        return BTreeSet::new();
    };
    tree.own_children(root)
        .iter()
        .filter(|&&obj| {
            tree.node(obj).type_name == TYPE_OBJECT && hierarchy_base(tree, obj) == Some(base)
        })
        .flat_map(|&obj| tree.children(obj).into_owned())
        .filter(|&f| tree.node(f).type_name == TYPE_FIELD && keep(f))
        .map(|f| tree.node(f).name.clone())
        .collect()
}

/// Every field name marked as a credential on any entity sharing a single-table hierarchy with
/// `entity`.
pub fn hierarchy_credential_names(tree: &Tree, root: NodeId, entity: NodeId) -> BTreeSet<String> {
    hierarchy_names(tree, root, entity, &|f| is_credential(tree, f))
}

/// Every field name of any entity sharing a single-table hierarchy with `entity`.
pub fn hierarchy_field_names(tree: &Tree, root: NodeId, entity: NodeId) -> BTreeSet<String> {
    hierarchy_names(tree, root, entity, &|_| true)
}

fn pinned_discriminator(tree: &Tree, obj: NodeId) -> Option<String> {
    if !is_tph_subtype(tree, obj) {
        return None;
    }
    let mut seen = vec![obj];
    let mut cur = tree.node(obj).super_node;
    while let Some(n) = cur {
        if seen.contains(&n) {
            return None;
        }
        seen.push(n);
        // ADR-0039 sanctioned own: an explicit walk up the `extends` chain, reading at each
        // level what THAT level declares, to find the level that is the hierarchy's base.
        if let Some(name) = tree
            .own_attr(n, ATTR_DISCRIMINATOR)
            .and_then(|a| a.value.as_str())
            && !name.is_empty()
        {
            return Some(name.to_string());
        }
        cur = tree.node(n).super_node;
    }
    None
}

/// Resolved `create` or `update` view group for an entity (ADR-0075).
struct WriteGroupResolution {
    explicit: bool,
    allowed_fields: Option<HashSet<String>>,
    view_validators_by_field: HashMap<String, Vec<NodeId>>,
}

impl WriteGroupResolution {
    fn empty() -> Self {
        Self {
            explicit: false,
            allowed_fields: None,
            view_validators_by_field: HashMap::new(),
        }
    }
}

fn has_explicit_group(tree: &Tree, obj: NodeId, verb: &str) -> bool {
    tree.children(obj).iter().any(|&c| {
        let n = tree.node(c);
        n.type_name == TYPE_GROUP && n.sub_type == GROUP_SUBTYPE_VIEWS && n.name == verb
    })
}

fn resolve_write_group(
    tree: &Tree,
    obj: NodeId,
    is_entity: bool,
    verb: &str,
) -> WriteGroupResolution {
    if !is_entity {
        return WriteGroupResolution::empty();
    }
    let explicit = has_explicit_group(tree, obj, verb);
    let entries = group_views(tree, obj, verb);
    let mut allowed = explicit.then(HashSet::new);
    let mut seen: HashSet<String> = HashSet::new();
    let mut view_validators_by_field: HashMap<String, Vec<NodeId>> = HashMap::new();
    for entry in entries {
        let Some(field) = entry.field else {
            continue;
        };
        let name = tree.node(field).name.clone();
        if let Some(set) = allowed.as_mut() {
            set.insert(name.clone());
        }
        if !seen.insert(name.clone()) {
            continue;
        }
        if let Some(view) = entry.view {
            let vals: Vec<NodeId> = tree
                .children(view)
                .iter()
                .copied()
                .filter(|&c| tree.node(c).type_name == TYPE_VALIDATOR)
                .collect();
            if !vals.is_empty() {
                view_validators_by_field.insert(name, vals);
            }
        }
    }
    WriteGroupResolution {
        explicit,
        allowed_fields: allowed,
        view_validators_by_field,
    }
}

fn has_required_validator(tree: &Tree, validators: &[NodeId]) -> bool {
    validators.iter().any(|&v| {
        let n = tree.node(v);
        n.type_name == TYPE_VALIDATOR && n.sub_type == "required"
    })
}

fn stricter_num(
    current: Option<serde_json::Number>,
    next: Option<serde_json::Number>,
    take_max: bool,
) -> Option<serde_json::Number> {
    match (current, next) {
        (None, b) => b,
        (a, None) => a,
        (Some(a), Some(b)) => {
            let af = a.as_f64();
            let bf = b.as_f64();
            match (af, bf) {
                (Some(x), Some(y)) => {
                    if (take_max && y > x) || (!take_max && y < x) {
                        Some(b)
                    } else {
                        Some(a)
                    }
                }
                _ => Some(a),
            }
        }
    }
}

/// The rules of one field, from its attributes, its `validator.*` children, and any active view validators.
fn field_rules(
    tree: &Tree,
    f: NodeId,
    kind: Kind,
    array: bool,
    required: bool,
    lenient: bool,
    extra_validators: &[NodeId],
) -> Rules {
    let mut rules = Rules::default();
    let mut authored_min_len = false;
    let mut length_min: Option<u64> = None;
    let mut length_max: Option<u64> = None;
    let mut seen_patterns: HashSet<String> = HashSet::new();
    let mut effective_required = required;
    for &v in tree.children(f).iter().chain(extra_validators.iter()) {
        let n = tree.node(v);
        if n.type_name != TYPE_VALIDATOR {
            continue;
        }
        match n.sub_type.as_str() {
            "required" => {
                effective_required = true;
            }
            "length" if !array => {
                if let Some(min) = u64_attr(tree, v, ATTR_MIN) {
                    authored_min_len = true;
                    length_min = Some(length_min.map_or(min, |cur| cur.max(min)));
                }
                if let Some(max) = u64_attr(tree, v, ATTR_MAX) {
                    length_max = Some(length_max.map_or(max, |cur| cur.min(max)));
                }
            }
            "numeric" if !array && kind.is_numeric() => {
                let bound = |name| tree.attr(v, name).and_then(Value::as_number).cloned();
                rules.min = stricter_num(rules.min.take(), bound(ATTR_MIN), true);
                rules.max = stricter_num(rules.max.take(), bound(ATTR_MAX), false);
            }
            "array" if array => {
                if let Some(min) = u64_attr(tree, v, ATTR_MIN) {
                    rules.min_items = Some(rules.min_items.map_or(min, |cur| cur.max(min)));
                }
                if let Some(max) = u64_attr(tree, v, ATTR_MAX) {
                    rules.max_items = Some(rules.max_items.map_or(max, |cur| cur.min(max)));
                }
            }
            "regex" if !array => {
                if let Some(pat) = str_attr(tree, v, ATTR_PATTERN)
                    && seen_patterns.insert(pat.to_string())
                {
                    if rules.pattern.is_none() {
                        rules.pattern = Some(pat.to_string());
                    } else {
                        rules.extra_patterns.push(pat.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(min) = length_min {
        rules.min_len = (min > 0).then_some(min);
    }
    if kind == Kind::Decimal {
        rules.digits = u64_attr(tree, f, ATTR_PRECISION)
            .map(|precision| (precision, u64_attr(tree, f, ATTR_SCALE).unwrap_or(0)));
    }
    if array {
        return rules;
    }
    let is_text = matches!(kind, Kind::String | Kind::Uri) || (kind == Kind::Inet && lenient);
    if !is_text {
        // A length or a pattern is a rule of text; a number or a date has neither.
        rules.min_len = None;
        rules.pattern = None;
        rules.extra_patterns.clear();
    } else {
        // `@maxLength` sizes an enum's column and is no rule of its value; on text the
        // tighter of it and the validator's bound wins.
        let attr_max = u64_attr(tree, f, ATTR_MAX_LENGTH);
        rules.max_len = attr_max.into_iter().chain(length_max).min();
        // A required string is not satisfied by the empty string, unless the model set a
        // minimum of its own (`@min: 0` says the empty string is fine).
        if kind == Kind::String && effective_required && !authored_min_len {
            rules.min_len = Some(1);
        }
    }
    rules.format = match kind {
        Kind::String => match str_attr(tree, f, ATTR_STRING_FORMAT) {
            Some(FORMAT_HOSTNAME) => Some(Format::Hostname),
            Some(FORMAT_EMAIL) => Some(Format::Email),
            _ => None,
        },
        Kind::Uri if !lenient => Some(Format::AbsoluteUri),
        Kind::Uuid => Some(Format::Uuid),
        Kind::Date => Some(Format::Date),
        Kind::Time => Some(Format::Time),
        Kind::Timestamp => Some(Format::Timestamp),
        _ => None,
    };
    rules
}

impl Plan {
    /// The plan of the model a generator was handed.
    pub fn of(ctx: &GenContext<'_>) -> Result<Plan, GenError> {
        Plan::build_with(
            ctx.tree,
            ctx.root,
            ctx.collection,
            ctx.reference_nodes,
            None,
            ctx.provided_packages,
        )
    }

    pub fn build(
        tree: &Tree,
        root: NodeId,
        collection: &Collection,
        reference: &BTreeSet<String>,
    ) -> Result<Plan, GenError> {
        Plan::build_with(tree, root, collection, reference, None, None)
    }

    /// The plan with the concrete `object.projection`s in `projections` planned too, each as a
    /// read shape in its package's crate named `<package crate><suffix>`: the crate of the
    /// generator that writes it (the contract types). A projection has no create or patch body.
    /// A served read (see [`is_served_read`]) is in every plan, in its model crate, so it is
    /// never planned a second time here.
    pub fn with_projections(
        ctx: &GenContext<'_>,
        suffix: &str,
        projections: &HashSet<NodeId>,
    ) -> Result<Plan, GenError> {
        Plan::build_with(
            ctx.tree,
            ctx.root,
            ctx.collection,
            ctx.reference_nodes,
            Some((suffix, projections)),
            ctx.provided_packages,
        )
    }

    fn build_with(
        tree: &Tree,
        root: NodeId,
        collection: &Collection,
        reference: &BTreeSet<String>,
        projections: Option<(&str, &HashSet<NodeId>)>,
        provided_packages: Option<&ProvidedPackages>,
    ) -> Result<Plan, GenError> {
        // Every concrete entity and value object (and, when asked, projection), in model order.
        let mut structs: Vec<StructPlan> = Vec::new();
        let mut by_node: HashMap<NodeId, usize> = HashMap::new();
        let index = ObjectIndex::build(tree, root);
        // A reference node loads and resolves but another run owns it (`reference` is the
        // set the load computed and already vetted). A `@provided` value object is supplied by
        // external code and never emitted here.
        for &id in tree.own_children(root) {
            let n = tree.node(id);
            let projection = n.sub_type == OBJECT_PROJECTION;
            let served_read = n.type_name == TYPE_OBJECT && is_served_read(tree, id);
            if n.type_name != TYPE_OBJECT
                || !(matches!(n.sub_type.as_str(), OBJECT_ENTITY | OBJECT_VALUE)
                    || served_read
                    || (projection && projections.is_some_and(|(_, set)| set.contains(&id))))
                || n.is_abstract
                || is_provided_value_object(tree, id)
                || reference.contains(&tree.resolution_key(id))
            {
                continue;
            }
            let pkg = tree.effective_package(id);
            let crate_name = match projections {
                Some((suffix, _)) if projection && !served_read => {
                    format!("{}{suffix}", crate_name(&pkg))
                }
                _ => crate_name(&pkg),
            };
            by_node.insert(id, structs.len());
            structs.push(StructPlan {
                node: id,
                key: tree.resolution_key(id),
                crate_name,
                type_name: type_ident(&n.name),
                name: n.name.clone(),
                doc: str_attr(tree, id, ATTR_DESCRIPTION).map(str::to_string),
                is_entity: n.sub_type == OBJECT_ENTITY,
                served_read,
                is_report: n.sub_type == OBJECT_REPORT,
                is_value: n.sub_type == OBJECT_VALUE,
                fields: Vec::new(),
                enums: Vec::new(),
                cross: Vec::new(),
                route: None,
            });
        }

        // FR-023: an imported value object that a generated object (or an in-scope template)
        // reaches through a field / @parameterRef / @payloadRef / @responseRef — transitively
        // through nested value objects — is generated alongside the application's own code so
        // the crates compile. When `scope.exclude` rules out a reached dependency value object,
        // stop before writing anything and name the field, the value object and the setting.
        if !collection.imported_packages.is_empty() {
            let mut visited: HashSet<NodeId> = structs.iter().map(|s| s.node).collect();
            let mut queue: std::collections::VecDeque<NodeId> =
                structs.iter().map(|s| s.node).collect();

            let mut reach = |via: String,
                             target: NodeId,
                             queue: &mut std::collections::VecDeque<NodeId>|
             -> Result<(), GenError> {
                let tn = tree.node(target);
                if tn.type_name != TYPE_OBJECT
                    || tn.sub_type != OBJECT_VALUE
                    || tn.is_abstract
                    || is_provided_value_object(tree, target)
                    || tree
                        .children(target)
                        .iter()
                        .any(|&c| is_a(tree, c, TYPE_SOURCE, "rdb"))
                {
                    return Ok(());
                }
                let fqn = tree.resolution_key(target);
                if collection.imported(&fqn) && collection.excludes(&fqn) {
                    return Err(unsupported(format!(
                        "field \"{via}\" reaches value object \"{fqn}\", which is ruled out by scope.exclude — remove \"{fqn}\" from scope.exclude in .metaobjects/config.json so the generated code can compile."
                    )));
                }
                if !by_node.contains_key(&target) && collection.imported(&fqn) {
                    let pkg = tree.effective_package(target);
                    by_node.insert(target, structs.len());
                    structs.push(StructPlan {
                        node: target,
                        key: fqn,
                        crate_name: crate_name(&pkg),
                        type_name: type_ident(&tn.name),
                        name: tn.name.clone(),
                        doc: str_attr(tree, target, ATTR_DESCRIPTION).map(str::to_string),
                        is_entity: false,
                        served_read: false,
                        is_report: false,
                        is_value: true,
                        fields: Vec::new(),
                        enums: Vec::new(),
                        cross: Vec::new(),
                        route: None,
                    });
                    if visited.insert(target) {
                        queue.push_back(target);
                    }
                } else if visited.insert(target) && !reference.contains(&fqn) {
                    queue.push_back(target);
                }
                Ok(())
            };

            for &id in tree.own_children(root) {
                let n = tree.node(id);
                if n.type_name != TYPE_TEMPLATE {
                    continue;
                }
                let tkey = tree.resolution_key(id);
                if !collection.in_scope(&tkey) || reference.contains(&tkey) {
                    continue;
                }
                for attr in [ATTR_PAYLOAD_REF, ATTR_RESPONSE_REF] {
                    if let Some(target) = index.ref_target(tree, id, attr) {
                        reach(format!("{tkey}.{attr}"), target, &mut queue)?;
                    }
                }
            }

            while let Some(curr) = queue.pop_front() {
                let ckey = tree.resolution_key(curr);
                for &f in tree.children(curr).iter() {
                    let fnode = tree.node(f);
                    if fnode.type_name != TYPE_FIELD {
                        continue;
                    }
                    if !matches!(fnode.sub_type.as_str(), "object" | "map") {
                        continue;
                    }
                    if let Some(target) = index.ref_target(tree, f, ATTR_OBJECT_REF) {
                        reach(format!("{ckey}.{}", fnode.name), target, &mut queue)?;
                    }
                }
                for &c in tree.children(curr).iter() {
                    let cnode = tree.node(c);
                    if cnode.type_name != TYPE_SOURCE {
                        continue;
                    }
                    if let Some(target) = index.ref_target(tree, c, ATTR_PARAMETER_REF) {
                        reach(format!("{ckey}.{}", cnode.name), target, &mut queue)?;
                    }
                }
            }
        }

        let mut crates: BTreeMap<String, CratePlan> = BTreeMap::new();
        for (i, s) in structs.iter().enumerate() {
            let pkg = tree.effective_package(s.node);
            let c = crates.entry(s.crate_name.clone()).or_default();
            let fresh = c.structs.is_empty();
            bind_package(c, &s.crate_name, pkg, fresh)?;
            c.structs.push(i);
        }

        // Fields.
        let mut shared: BTreeMap<NodeId, TypeRef> = BTreeMap::new();
        let mut external_deps: BTreeMap<String, String> = BTreeMap::new();
        let mut provided_structs: Vec<ProvidedStructPlan> = Vec::new();
        let mut provided_by_node: HashMap<NodeId, usize> = HashMap::new();

        for i in 0..structs.len() {
            let (node, owner_crate, owner_type, owner_name, owner_key, is_entity) = {
                let s = &structs[i];
                (
                    s.node,
                    s.crate_name.clone(),
                    s.type_name.clone(),
                    s.name.clone(),
                    s.key.clone(),
                    s.is_entity,
                )
            };
            let create_group = resolve_write_group(tree, node, is_entity, GROUP_NAME_CREATE);
            let update_group = resolve_write_group(tree, node, is_entity, GROUP_NAME_UPDATE);
            let mut primary: HashSet<String> = HashSet::new();
            let mut generated_key: HashSet<String> = HashSet::new();
            for &c in tree.children(node).iter() {
                if !is_a(tree, c, TYPE_IDENTITY, IDENTITY_PRIMARY) {
                    continue;
                }
                let members = names_attr(tree, c, ATTR_FIELDS);
                if str_attr(tree, c, ATTR_GENERATION).is_some_and(|g| GENERATED_KEYS.contains(&g)) {
                    generated_key.extend(members.iter().cloned());
                }
                primary.extend(members);
            }
            let pinned = pinned_discriminator(tree, node);
            let request_keys = request_key_field_names(tree, root, &index, node);
            let sibling_credentials = hierarchy_credential_names(tree, root, node);
            let mut fields: Vec<FieldPlan> = Vec::new();
            let mut enums: Vec<EnumPlan> = Vec::new();
            for &f in tree.children(node).iter() {
                let fnode = tree.node(f);
                if fnode.type_name != TYPE_FIELD {
                    continue;
                }
                let what = format!("{owner_key}.{}", fnode.name);
                let kind = Kind::of(&fnode.sub_type).ok_or_else(|| {
                    unsupported(format!(
                        "{what} has the field subtype {}, which has no Rust mapping",
                        fnode.sub_type
                    ))
                })?;
                let lenient = bool_attr(tree, f, ATTR_LENIENT);
                let array = tree.resolved_is_array(f);
                let mut boxed = false;
                let ty = match kind {
                    Kind::Enum => {
                        if let Some(decl) = shared_enum_declaration(tree, root, f) {
                            // ADR-0039 sanctioned own: `@provided` marks THIS declaration as
                            // supplied by hand-written code, like `abstract`; it does not
                            // flow down an extends chain.
                            if tree
                                .own_attr(decl, ATTR_PROVIDED)
                                .and_then(|a| a.value.as_bool())
                                == Some(true)
                            {
                                let pkg = tree.effective_package(decl);
                                let type_name = type_ident(&tree.node(decl).name);
                                let tr = resolve_provided_type(
                                    provided_packages,
                                    "enum",
                                    decl,
                                    &tree.node(decl).name,
                                    &pkg,
                                    &type_name,
                                    &mut external_deps,
                                )?;
                                Ty::Ref(tr)
                            } else {
                                let target = shared.entry(decl).or_insert_with(|| {
                                    TypeRef::generated(
                                        crate_name(&tree.effective_package(decl)),
                                        type_ident(&tree.node(decl).name),
                                    )
                                });
                                Ty::Ref(target.clone())
                            }
                        } else {
                            let symbols = enum_members(tree, f, &what)?;
                            let name = format!("{owner_type}{}", pascal(&fnode.name));
                            let doc = str_attr(tree, f, ATTR_DESCRIPTION).map(str::to_string);
                            enums.push(plan_enum(&name, &symbols, doc)?);
                            Ty::Ref(TypeRef::generated(owner_crate.clone(), name))
                        }
                    }
                    Kind::Object => match str_attr(tree, f, ATTR_OBJECT_REF) {
                        // The loader refuses a field.object without an @objectRef
                        // (ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF), so none reaches here.
                        None => {
                            return Err(unsupported(format!(
                                "{what} is a field.object with no @objectRef"
                            )));
                        }
                        Some(r) => {
                            if let Some(pnode) = index
                                .ref_target(tree, f, ATTR_OBJECT_REF)
                                .filter(|&t| is_provided_value_object(tree, t))
                            {
                                let tr = plan_provided_vo(
                                    tree,
                                    root,
                                    &index,
                                    &structs,
                                    &by_node,
                                    pnode,
                                    provided_packages,
                                    &mut shared,
                                    &mut external_deps,
                                    &mut provided_structs,
                                    &mut provided_by_node,
                                    &mut HashSet::new(),
                                )?;
                                Ty::Ref(tr)
                            } else {
                                let target =
                                    bound_struct(&index, &by_node, tree, f).ok_or_else(|| {
                                        unsupported(format!(
                                            "{what} refers to {r}, which is not a concrete entity or value object the entity generator emits"
                                        ))
                                    })?;
                                boxed = !array;
                                Ty::Ref(TypeRef::generated(
                                    structs[target].crate_name.clone(),
                                    structs[target].type_name.clone(),
                                ))
                            }
                        }
                    },
                    Kind::Map => {
                        let value = if let Some(r) = str_attr(tree, f, ATTR_OBJECT_REF) {
                            if let Some(pnode) = index
                                .ref_target(tree, f, ATTR_OBJECT_REF)
                                .filter(|&t| is_provided_value_object(tree, t))
                            {
                                let tr = plan_provided_vo(
                                    tree,
                                    root,
                                    &index,
                                    &structs,
                                    &by_node,
                                    pnode,
                                    provided_packages,
                                    &mut shared,
                                    &mut external_deps,
                                    &mut provided_structs,
                                    &mut provided_by_node,
                                    &mut HashSet::new(),
                                )?;
                                Ty::Ref(tr)
                            } else {
                                let target =
                                    bound_struct(&index, &by_node, tree, f).ok_or_else(|| {
                                        unsupported(format!(
                                            "{what} is a map of {r}, which is not a concrete entity or value object the entity generator emits"
                                        ))
                                    })?;
                                Ty::Ref(TypeRef::generated(
                                    structs[target].crate_name.clone(),
                                    structs[target].type_name.clone(),
                                ))
                            }
                        } else {
                            let vt = str_attr(tree, f, ATTR_VALUE_TYPE).unwrap_or("string");
                            Kind::of(vt).and_then(|k| scalar(k, false)).ok_or_else(|| {
                                unsupported(format!(
                                    "{what} is a map with the unsupported @valueType {vt}"
                                ))
                            })?
                        };
                        Ty::Map(Box::new(value))
                    }
                    other => scalar(other, lenient).expect("every scalar kind has a type"),
                };
                // A map is one value, never wrapped in a Vec.
                let array = array && kind != Kind::Map;
                let required = bool_attr(tree, f, ATTR_REQUIRED);
                let field_has_required_validator = tree.children(f).iter().any(|&c| {
                    let cn = tree.node(c);
                    cn.type_name == TYPE_VALIDATOR && cn.sub_type == "required"
                });
                let is_primary = primary.contains(&fnode.name);
                let derived = tree
                    .children(f)
                    .iter()
                    .any(|&c| tree.node(c).type_name == TYPE_ORIGIN);
                let mutability = str_attr(tree, f, ATTR_MUTABILITY).unwrap_or("");
                let is_pinned = pinned.as_deref() == Some(fnode.name.as_str());
                let server_filled =
                    has_starting_value(tree, f) || tree.attr(f, ATTR_AUTO_SET).is_some();
                let credential = is_credential(tree, f);
                let form_excluded = bool_attr(tree, f, ATTR_FORM_EXCLUDE);
                let create_excluded_by_group = create_group
                    .allowed_fields
                    .as_ref()
                    .is_some_and(|allowed| !allowed.contains(&fnode.name));
                if create_group.explicit
                    && create_excluded_by_group
                    && !generated_key.contains(&fnode.name)
                    && mutability != MUTABILITY_READ_ONLY
                    && !derived
                    && !is_pinned
                    && !server_filled
                    && !credential
                    && !form_excluded
                    && (required || field_has_required_validator || is_primary)
                {
                    return Err(unsupported(format!(
                        "Entity \"{owner_name}\" omits required field \"{}\" from its \"create\" group with no default or generated value.",
                        fnode.name
                    )));
                }
                let create_view_vals = create_group
                    .view_validators_by_field
                    .get(&fnode.name)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let update_view_vals = update_group
                    .view_validators_by_field
                    .get(&fnode.name)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let create_required_by_view = has_required_validator(tree, create_view_vals);
                let update_required_by_view = has_required_validator(tree, update_view_vals);
                let create = if !is_entity
                    || generated_key.contains(&fnode.name)
                    || mutability == MUTABILITY_READ_ONLY
                    || derived
                    || is_pinned
                    || create_excluded_by_group
                {
                    Presence::Absent
                } else if (required || create_required_by_view || is_primary) && !server_filled {
                    Presence::Required
                } else {
                    Presence::Optional
                };
                let update_excluded_by_group = update_group
                    .allowed_fields
                    .as_ref()
                    .is_some_and(|allowed| !allowed.contains(&fnode.name));
                let patch = is_entity
                    && !is_primary
                    && !derived
                    && !is_pinned
                    && !matches!(mutability, MUTABILITY_READ_ONLY | MUTABILITY_WRITE_ONCE)
                    && !update_excluded_by_group;
                let optional = !(required || is_primary);
                let patch_not_null = !optional || update_required_by_view;
                // A filter or an order on a secret leaks it, so a credential (a field carrying
                // `@secret: true` or a `view.password`, or a column a sibling subtype marks as one)
                // is on neither allowlist, whatever the model marks.
                let credential = credential || sibling_credentials.contains(&fnode.name);
                let filterable = bool_attr(tree, f, ATTR_FILTERABLE)
                    && !credential
                    && !matches!(kind, Kind::Object | Kind::Map);
                let request_key = !filterable
                    && !credential
                    && !array
                    && !matches!(kind, Kind::Object | Kind::Map)
                    && request_keys.contains(&fnode.name);
                // `@sortable` when the model says, else sortable exactly when filterable: the
                // rule every port's sort allowlist follows.
                let sortable = !credential
                    && tree
                        .attr(f, ATTR_SORTABLE)
                        .and_then(Value::as_bool)
                        .unwrap_or(bool_attr(tree, f, ATTR_FILTERABLE));
                let base_rules = field_rules(tree, f, kind, array, required, lenient, &[]);
                let create_rules = if create_view_vals.is_empty() {
                    base_rules.clone()
                } else {
                    field_rules(tree, f, kind, array, required, lenient, create_view_vals)
                };
                let patch_rules = if update_view_vals.is_empty() {
                    base_rules.clone()
                } else {
                    field_rules(tree, f, kind, array, required, lenient, update_view_vals)
                };
                fields.push(FieldPlan {
                    node: f,
                    wire: fnode.name.clone(),
                    ident: field_ident(&fnode.name),
                    ty,
                    kind,
                    array,
                    optional,
                    boxed,
                    doc: str_attr(tree, f, ATTR_DESCRIPTION).map(str::to_string),
                    required,
                    primary: is_primary,
                    credential,
                    local_time: bool_attr(tree, f, ATTR_LOCAL_TIME),
                    create,
                    patch,
                    patch_not_null,
                    rules: base_rules,
                    create_rules,
                    patch_rules,
                    filter_ops: if filterable {
                        ops_for_field(tree, f).to_vec()
                    } else if request_key {
                        ops_for_field(tree, f)
                            .iter()
                            .copied()
                            .filter(|op| matches!(*op, "eq" | "in"))
                            .collect()
                    } else {
                        Vec::new()
                    },
                    sortable,
                });
            }
            check_fields(&owner_key, &fields)?;
            for f in &fields {
                for r in [&f.rules, &f.create_rules, &f.patch_rules] {
                    for source in r.pattern.iter().chain(r.extra_patterns.iter()) {
                        if let Err(e) = Pattern::parse(source) {
                            return Err(unsupported(format!(
                                "{owner_key}.{}: the validator.regex pattern {source:?} uses a construct the generated matcher does not support ({e})",
                                f.wire
                            )));
                        }
                    }
                }
            }
            structs[i].cross = cross_rules(tree, node, &fields);
            structs[i].fields = fields;
            structs[i].enums = enums;
        }

        // A report's fields come from its shape, each typed like the field it carries the type
        // of (planned above, on the entity that has it) or by its subtype alone.
        for i in 0..structs.len() {
            if !structs[i].is_report {
                continue;
            }
            let fields = report_fields(tree, &index, &structs, i)?;
            check_fields(&structs[i].key, &fields)?;
            structs[i].fields = fields;
        }

        // Also resolve any `@provided` value object reached directly by in-scope templates
        // (`@payloadRef` / `@responseRef`) or operations (`@inputRef` / `@outputRef`) even when no
        // entity field references it.
        for &id in tree.own_children(root) {
            let n = tree.node(id);
            let tkey = tree.resolution_key(id);
            if !collection.in_scope(&tkey) || reference.contains(&tkey) {
                continue;
            }
            if n.type_name == TYPE_TEMPLATE && !n.is_abstract {
                for attr in [ATTR_PAYLOAD_REF, ATTR_RESPONSE_REF] {
                    if let Some(pnode) = index
                        .ref_target(tree, id, attr)
                        .filter(|&t| is_provided_value_object(tree, t))
                    {
                        plan_provided_vo(
                            tree,
                            root,
                            &index,
                            &structs,
                            &by_node,
                            pnode,
                            provided_packages,
                            &mut shared,
                            &mut external_deps,
                            &mut provided_structs,
                            &mut provided_by_node,
                            &mut HashSet::new(),
                        )?;
                    }
                }
            }
            if n.type_name == "operation" || n.type_name == "api" {
                let mut stack = vec![id];
                while let Some(cur) = stack.pop() {
                    let cn = tree.node(cur);
                    if cn.type_name == "operation" {
                        for attr in ["inputRef", "outputRef"] {
                            if let Some(pnode) = index
                                .ref_target(tree, cur, attr)
                                .filter(|&t| is_provided_value_object(tree, t))
                            {
                                plan_provided_vo(
                                    tree,
                                    root,
                                    &index,
                                    &structs,
                                    &by_node,
                                    pnode,
                                    provided_packages,
                                    &mut shared,
                                    &mut external_deps,
                                    &mut provided_structs,
                                    &mut provided_by_node,
                                    &mut HashSet::new(),
                                )?;
                            }
                        }
                    } else {
                        stack.extend(tree.own_children(cur).iter().copied());
                    }
                }
            }
        }

        // Shared enums are materialized once, in their declaration's package, and only when a
        // field consumes them.
        for (&decl, target) in &shared {
            let symbols = enum_members(tree, decl, &tree.resolution_key(decl))?;
            let plan = plan_enum(
                &target.type_name,
                &symbols,
                str_attr(tree, decl, ATTR_DESCRIPTION).map(str::to_string),
            )?;
            let pkg = tree.effective_package(decl);
            let c = crates.entry(target.crate_name.clone()).or_default();
            let fresh = c.structs.is_empty() && c.shared_enums.is_empty();
            bind_package(c, &target.crate_name, pkg, fresh)?;
            c.shared_enums.push((decl, plan));
        }

        let null_members = match collection.wire_format.null_members {
            metaobjects::config::WireNullMembers::Omit => NullMembers::Omit,
            _ => NullMembers::Emit,
        };
        let mut plan = Plan {
            structs,
            provided_structs,
            crates,
            external_deps,
            null_members,
            warnings: Vec::new(),
        };
        plan.routes(tree, root, &index, &by_node, collection)?;
        plan.link_dependencies();
        plan.check_names()?;
        plan.check_cycles()?;
        plan.box_cycles();
        Ok(plan)
    }

    /// Where each served entity lives. An entity is served when it is concrete and backed by
    /// a store (it declares or inherits a `source.rdb`), which is the rule every port's
    /// route generator follows.
    fn routes(
        &mut self,
        tree: &Tree,
        root: NodeId,
        index: &ObjectIndex,
        by_node: &HashMap<NodeId, usize>,
        collection: &Collection,
    ) -> Result<(), GenError> {
        let registry = NamingRegistry::builtin();
        let ctx = NamingCtx::new(&registry, &collection.physical_naming);
        let fail = |e: metaobjects::errors::MetaError| unsupported(e.to_string());
        for i in 0..self.structs.len() {
            let s = &self.structs[i];
            if s.served_read {
                let path = collection_segment(tree, s.node, &ctx).map_err(fail)?;
                let keys: Vec<usize> = (0..s.fields.len())
                    .filter(|&k| s.fields[k].primary)
                    .collect();
                let key = match keys.as_slice() {
                    [only]
                        if !s.fields[*only].array
                            && matches!(s.fields[*only].ty, Ty::Str | Ty::Prim("i32" | "i64")) =>
                    {
                        Some(*only)
                    }
                    _ => None,
                };
                self.structs[i].route = Some(Route {
                    path,
                    read_only: true,
                    append_only: false,
                    key,
                    traversals: Vec::new(),
                });
                continue;
            }
            if !s.is_entity || !emits_instance_artifacts(tree, s.node) {
                continue;
            }
            let mut path = None;
            if is_tph_subtype(tree, s.node) {
                // A subtype is served under its hierarchy's base, at its discriminator value
                // in lower case.
                // ADR-0039 sanctioned own: `@discriminatorValue` is THIS subtype's value, and
                // the base is found by reading each ancestor's own `@discriminator`.
                let value = tree
                    .own_attr(s.node, ATTR_DISCRIMINATOR_VALUE)
                    .and_then(|a| a.value.as_str())
                    .unwrap_or_default()
                    .to_lowercase();
                let mut cur = tree.node(s.node).super_node;
                let mut seen = vec![s.node];
                while let Some(n) = cur {
                    if seen.contains(&n) {
                        break;
                    }
                    seen.push(n);
                    if tree.own_attr(n, ATTR_DISCRIMINATOR).is_some() {
                        let base = collection_segment(tree, n, &ctx).map_err(fail)?;
                        path = Some(format!("{base}/{value}"));
                        break;
                    }
                    cur = tree.node(n).super_node;
                }
            }
            let path = match path {
                Some(p) => p,
                None => collection_segment(tree, s.node, &ctx).map_err(fail)?,
            };
            let read_only = primary_rdb_source(tree, s.node, &ctx)
                .map_err(fail)?
                .is_some_and(|source| source_is_read_only(tree, source));
            let append_only =
                !read_only && metaobjects::append_only::is_append_only(tree, root, s.node);
            let keys: Vec<usize> = s
                .fields
                .iter()
                .enumerate()
                .filter(|(_, f)| f.primary)
                .map(|(k, _)| k)
                .collect();
            // The `/{id}` routes take one key written as text or as a whole number.
            let key = match keys.as_slice() {
                [only]
                    if !s.fields[*only].array
                        && matches!(s.fields[*only].ty, Ty::Str | Ty::Prim("i32" | "i64")) =>
                {
                    Some(*only)
                }
                _ => None,
            };
            let mut traversals = Vec::new();
            for &r in tree.children(s.node).iter() {
                if tree.node(r).type_name != TYPE_RELATIONSHIP
                    || str_attr(tree, r, ATTR_CARDINALITY) != Some(CARDINALITY_MANY)
                    || str_attr(tree, r, ATTR_THROUGH).is_none()
                {
                    continue;
                }
                if let Some(target) = bound_struct(index, by_node, tree, r) {
                    if let Ok(refs) = metaobjects::validate::relationships::derive_m2m_references(
                        tree, index, r, s.node,
                    ) {
                        let composite = [refs.source_ref, refs.target_ref].iter().any(|&ref_node| {
                            matches!(tree.attr(ref_node, ATTR_FIELDS), Some(Value::Array(f)) if f.len() > 1)
                        });
                        let mismatch = if composite {
                            [refs.source_ref, refs.target_ref]
                                .into_iter()
                                .find_map(|ref_node| {
                                    if metaobjects::validate::relationships::reference_key_pairs(
                                        tree, index, ref_node,
                                    )
                                    .is_some()
                                    {
                                        None
                                    } else {
                                        let fields = names_attr(tree, ref_node, ATTR_FIELDS);
                                        let target_ref =
                                            str_attr(tree, ref_node, ATTR_REFERENCES)
                                                .unwrap_or_default();
                                        Some(format!(
                                            "identity.reference \"{}\" on \"{}\" has {} @fields ({}), which do not match the key of \"{}\" one for one. Name the referenced fields: @references: \"<Entity>.<field>,<field>\".",
                                            tree.node(ref_node).name,
                                            tree.node(refs.junction).name,
                                            fields.len(),
                                            fields.join(", "),
                                            target_ref,
                                        ))
                                    }
                                })
                        } else {
                            None
                        };
                        if let Some(err) = mismatch {
                            let msg = format!(
                                "M:N relationship \"{}.{}\" gets no traversal route: {err}",
                                s.name,
                                tree.node(r).name
                            );
                            eprintln!("warning: {msg}");
                            self.warnings.push(msg);
                            continue;
                        }
                    }
                    traversals.push(Traversal {
                        name: tree.node(r).name.clone(),
                        target,
                    });
                }
            }
            self.structs[i].route = Some(Route {
                path,
                read_only,
                append_only,
                key,
                traversals,
            });
        }
        Ok(())
    }

    /// Every reference into another crate is a dependency on it (sibling path or external).
    fn link_dependencies(&mut self) {
        let mut edges: Vec<(String, String)> = Vec::new();
        for s in &self.structs {
            let mut visited: HashSet<NodeId> = HashSet::new();
            let mut queue: Vec<&FieldPlan> = s.fields.iter().collect();
            while let Some(f) = queue.pop() {
                if let Some(t) = f.ty.type_ref() {
                    if t.crate_name != s.crate_name {
                        edges.push((s.crate_name.clone(), t.crate_name.clone()));
                    }
                    if let Some(p) = self.provided_struct_of(t)
                        && visited.insert(p.node)
                    {
                        queue.extend(p.fields.iter());
                    }
                }
            }
        }
        for (from, to) in edges {
            let c = self.crates.get_mut(&from).expect("crate");
            if let Some(ext) = self.external_deps.get(&to) {
                c.external_deps.insert(to.clone(), ext.clone());
            }
            c.deps.insert(to);
        }
    }

    /// The externally-provided value object `t` names, if any.
    pub fn provided_struct_of(&self, t: &TypeRef) -> Option<&ProvidedStructPlan> {
        self.provided_struct_by_node(t.provided?)
    }

    /// The externally-provided value object declared by `node`, if any.
    pub fn provided_struct_by_node(&self, node: NodeId) -> Option<&ProvidedStructPlan> {
        self.provided_structs.iter().find(|p| p.node == node)
    }

    /// Two types of one crate must not share a Rust name or a module name, and a model crate
    /// must not take the name of a crate the generators write themselves.
    fn check_names(&self) -> Result<(), GenError> {
        let mut crate_names: BTreeMap<String, String> = BTreeMap::new();
        let mut claim_crate =
            |name: String, origin: String| match crate_names.insert(name.clone(), origin.clone()) {
                Some(prev) => Err(GenError::new(
                    ERR_NAME_COLLISION,
                    format!("{origin} and {prev} are both the crate {name}"),
                )),
                None => Ok(()),
            };
        for shared in [
            SUPPORT_CRATE,
            CLIENT_CRATE,
            CLI_CRATE,
            CONTRACT_CRATE,
            STORE_CRATE,
            SERVICE_CRATE,
            HTTP_CRATE,
            SECURITY_TESTS_CRATE,
        ] {
            claim_crate(
                shared.to_string(),
                format!("the generated support crate {shared}"),
            )?;
        }
        for (cname, c) in &self.crates {
            let origin = |layer: &str| format!("the {layer} of the package '{}'", c.package);
            claim_crate(cname.clone(), origin("model"))?;
            if c.structs.iter().any(|&i| self.structs[i].route.is_some()) {
                claim_crate(format!("{cname}{CLIENT_SUFFIX}"), origin("client"))?;
                claim_crate(format!("{cname}{CLI_SUFFIX}"), origin("commands"))?;
                claim_crate(format!("{cname}{STORE_SUFFIX}"), origin("store"))?;
                claim_crate(format!("{cname}{SERVICE_SUFFIX}"), origin("service"))?;
                claim_crate(format!("{cname}{HTTP_SUFFIX}"), origin("transport"))?;
            }
        }
        for (cname, c) in &self.crates {
            let mut types: BTreeMap<String, String> = BTreeMap::new();
            let mut modules: BTreeMap<String, String> = BTreeMap::new();
            let mut claim = |ty: &str, origin: String, module: Option<String>| {
                if let Some(prev) = types.insert(ty.to_string(), origin.clone()) {
                    return Err(GenError::new(
                        ERR_NAME_COLLISION,
                        format!("crate {cname}: {origin} and {prev} are both named {ty}"),
                    ));
                }
                if let Some(m) = module
                    && let Some(prev) = modules.insert(m.clone(), origin.clone())
                {
                    return Err(GenError::new(
                        ERR_NAME_COLLISION,
                        format!("crate {cname}: {origin} and {prev} both become the module {m}"),
                    ));
                }
                Ok(())
            };
            for &i in &c.structs {
                let s = &self.structs[i];
                claim(&s.type_name, s.key.clone(), Some(s.module()))?;
                if s.has_inputs() {
                    claim(
                        &s.create_name(),
                        format!("the create body of {}", s.key),
                        None,
                    )?;
                    claim(
                        &s.patch_name(),
                        format!("the patch body of {}", s.key),
                        None,
                    )?;
                }
                for e in &s.enums {
                    claim(&e.type_name, format!("the enum {}", e.type_name), None)?;
                }
            }
            for (decl, e) in &c.shared_enums {
                claim(
                    &e.type_name,
                    format!("the shared enum declaration #{}", decl.index()),
                    Some(module_name(&e.type_name)),
                )?;
            }
        }
        Ok(())
    }

    /// Cargo refuses cyclic path dependencies, so two packages that refer to each other
    /// cannot become two crates.
    fn check_cycles(&self) -> Result<(), GenError> {
        #[derive(Clone, Copy, PartialEq)]
        enum Mark {
            Open,
            Done,
        }
        fn visit<'a>(
            name: &'a str,
            crates: &'a BTreeMap<String, CratePlan>,
            marks: &mut HashMap<&'a str, Mark>,
            path: &mut Vec<&'a str>,
        ) -> Option<Vec<String>> {
            match marks.get(name) {
                Some(Mark::Done) => return None,
                Some(Mark::Open) => {
                    let start = path.iter().position(|p| *p == name).unwrap_or(0);
                    let mut cycle: Vec<String> =
                        path[start..].iter().map(|s| s.to_string()).collect();
                    cycle.push(name.to_string());
                    return Some(cycle);
                }
                None => {}
            }
            marks.insert(name, Mark::Open);
            path.push(name);
            if let Some(c) = crates.get(name) {
                for dep in &c.deps {
                    if let Some(cycle) = visit(dep, crates, marks, path) {
                        return Some(cycle);
                    }
                }
            }
            path.pop();
            marks.insert(name, Mark::Done);
            None
        }
        let mut marks = HashMap::new();
        for name in self.crates.keys() {
            if let Some(cycle) = visit(name, &self.crates, &mut marks, &mut Vec::new()) {
                return Err(GenError::new(
                    ERR_CRATE_CYCLE,
                    format!(
                        "these packages refer to each other, so their crates would depend on each other, which Cargo refuses: {}",
                        cycle.join(" -> ")
                    ),
                ));
            }
        }
        Ok(())
    }

    /// The index of the struct a type reference names.
    pub fn struct_of(&self, t: &TypeRef) -> Option<usize> {
        if t.module.is_some() {
            return None;
        }
        self.structs
            .iter()
            .position(|s| s.crate_name == t.crate_name && s.type_name == t.type_name)
    }

    /// A struct that contains itself by value, directly or through others, has no size.
    /// Every by-value containment edge that lies inside a cycle goes through a `Box`.
    fn box_cycles(&mut self) {
        let index: HashMap<(&str, &str), usize> = self
            .structs
            .iter()
            .enumerate()
            .map(|(i, s)| ((s.crate_name.as_str(), s.type_name.as_str()), i))
            .collect();
        let edges: Vec<Vec<(usize, usize)>> = self
            .structs
            .iter()
            .map(|s| {
                s.fields
                    .iter()
                    .enumerate()
                    .filter(|(_, f)| f.boxed)
                    .filter_map(|(fi, f)| {
                        let t = f.ty.type_ref()?;
                        let target = *index.get(&(t.crate_name.as_str(), t.type_name.as_str()))?;
                        Some((fi, target))
                    })
                    .collect()
            })
            .collect();
        let adjacency: Vec<Vec<usize>> = edges
            .iter()
            .map(|e| e.iter().map(|&(_, t)| t).collect())
            .collect();
        let component = strongly_connected(&adjacency);
        let mut cyclic: Vec<(usize, usize)> = Vec::new();
        for (si, list) in edges.iter().enumerate() {
            for &(fi, target) in list {
                if component[si] == component[target] {
                    cyclic.push((si, fi));
                }
            }
        }
        for s in &mut self.structs {
            for f in &mut s.fields {
                f.boxed = false;
            }
        }
        for (si, fi) in cyclic {
            self.structs[si].fields[fi].boxed = true;
        }
    }

    /// The model crates a run limited to `entities` writes, or `None` for every crate.
    ///
    /// A named run emits every file of every crate that contains a named object, plus the
    /// crates those depend on: a crate's manifest declares a path dependency on every crate
    /// its fields reference, so a dependency left out would leave output `cargo check` cannot
    /// build. Unchanged bytes are never rewritten, so re-emitting a dependency costs nothing.
    pub fn selected_crates(
        &self,
        entities: &[String],
    ) -> Result<Option<HashSet<String>>, GenError> {
        if entities.is_empty() {
            return Ok(None);
        }
        let mut picked = HashSet::new();
        for name in entities {
            let exact = name.strip_prefix(PACKAGE_SEP);
            let hits: Vec<usize> = self
                .structs
                .iter()
                .enumerate()
                .filter(|(_, s)| match exact {
                    Some(key) => s.key == key,
                    None => {
                        s.key == *name || s.key.rsplit(PACKAGE_SEP).next() == Some(name.as_str())
                    }
                })
                .map(|(i, _)| i)
                .collect();
            match hits.as_slice() {
                [] => {
                    return Err(GenError::new(
                        ERR_UNSUPPORTED,
                        format!("no entity or value object named {name}"),
                    ));
                }
                [only] => {
                    picked.insert(*only);
                }
                many => {
                    let keys: Vec<&str> =
                        many.iter().map(|&i| self.structs[i].key.as_str()).collect();
                    return Err(GenError::new(
                        ERR_NAME_COLLISION,
                        format!(
                            "{name} names more than one entity or value object ({}); name one by its full key, `::Name` for a package-less object or `pkg::Name`",
                            keys.join(", ")
                        ),
                    ));
                }
            }
        }
        let mut chosen: HashSet<String> = self
            .crates
            .iter()
            .filter(|(_, c)| c.structs.iter().any(|i| picked.contains(i)))
            .map(|(name, _)| name.clone())
            .collect();
        let mut queue: Vec<String> = chosen.iter().cloned().collect();
        while let Some(name) = queue.pop() {
            if let Some(c) = self.crates.get(&name) {
                for dep in &c.deps {
                    if chosen.insert(dep.clone()) {
                        queue.push(dep.clone());
                    }
                }
            }
        }
        Ok(Some(chosen))
    }

    /// The served entities of a model crate, in model order: what the client and the
    /// command line reach. A served read (a projection or a report) is not one of them yet,
    /// because no Rust transport serves it (it is on the API ledger, `docs/ports/rust.md`).
    pub fn served<'a>(&'a self, c: &'a CratePlan) -> impl Iterator<Item = &'a StructPlan> {
        self.stored(c).filter(|s| !s.served_read)
    }

    /// The stored objects of a model crate, in model order: the served entities and the
    /// served reads, each with the store functions of its route.
    pub fn stored<'a>(&'a self, c: &'a CratePlan) -> impl Iterator<Item = &'a StructPlan> {
        c.structs
            .iter()
            .map(|&i| &self.structs[i])
            .filter(|s| s.route.is_some())
    }
}

// ---- served reads ------------------------------------------------------------------------

/// A concrete `object.projection` or `object.report` whose read source is a view: its own
/// read-only source with `@role: primary`, else its first own read-only source. Every port's
/// generators serve exactly these (`servedReport` in TypeScript, and its projection twin).
pub fn is_served_read(tree: &Tree, obj: NodeId) -> bool {
    let n = tree.node(obj);
    if n.is_abstract || !matches!(n.sub_type.as_str(), OBJECT_PROJECTION | OBJECT_REPORT) {
        return false;
    }
    // ADR-0039 sanctioned own: a read model's source is the one it declares itself.
    let read_only: Vec<NodeId> = tree
        .own_children(obj)
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name == TYPE_SOURCE && source_is_read_only(tree, c))
        .collect();
    read_only
        .iter()
        .copied()
        .find(|&s| source_role(tree, s) == SOURCE_ROLE_PRIMARY)
        .or_else(|| read_only.first().copied())
        .is_some_and(|s| source_effective_kind(tree, s) == SOURCE_KIND_VIEW)
}

/// The fields of the report at `structs[at]`, from its shape (FR-044 Table B and C). A
/// field that carries the type of an `@of` field copies that field's plan; any other is the
/// scalar of its subtype. Every field may be filtered by its subtype's band and sorted, and
/// none is written.
fn report_fields(
    tree: &Tree,
    index: &ObjectIndex,
    structs: &[StructPlan],
    at: usize,
) -> Result<Vec<FieldPlan>, GenError> {
    let report = &structs[at];
    let shape = report_shape(tree, index, report.node).map_err(unsupported)?;
    let mut out = Vec::new();
    for f in shape.fields {
        let what = format!("{}.{}", report.key, f.name);
        let copied = f.type_source.and_then(|ts| {
            structs
                .iter()
                .flat_map(|s| s.fields.iter())
                .find(|p| p.node == ts)
                .cloned()
        });
        let mut plan = match copied {
            Some(p) => p,
            None => {
                let kind = Kind::of(&f.sub_type).ok_or_else(|| {
                    unsupported(format!(
                        "{what} has the subtype {}, which has no Rust mapping",
                        f.sub_type
                    ))
                })?;
                let ty = scalar(kind, false).ok_or_else(|| {
                    unsupported(format!(
                        "{what} carries the type of a field the Rust generators do not plan"
                    ))
                })?;
                FieldPlan {
                    node: f.type_source.unwrap_or(report.node),
                    wire: String::new(),
                    ident: String::new(),
                    ty,
                    kind,
                    array: false,
                    optional: true,
                    boxed: false,
                    doc: None,
                    required: false,
                    primary: false,
                    credential: false,
                    local_time: false,
                    create: Presence::Absent,
                    patch: false,
                    patch_not_null: false,
                    rules: Rules::default(),
                    create_rules: Rules::default(),
                    patch_rules: Rules::default(),
                    filter_ops: Vec::new(),
                    sortable: false,
                }
            }
        };
        plan.wire = f.name.clone();
        plan.ident = field_ident(&f.name);
        plan.optional = !f.required;
        plan.required = f.required;
        plan.primary = false;
        // A column that carries a credential's type carries its value too (a dimension over it,
        // or its `min`/`max`), so it stays a credential: never returned, filtered or sorted.
        plan.doc = None;
        plan.create = Presence::Absent;
        plan.patch = false;
        plan.patch_not_null = false;
        plan.rules = Rules::default();
        plan.create_rules = Rules::default();
        plan.patch_rules = Rules::default();
        plan.filter_ops = if plan.credential || matches!(plan.kind, Kind::Object | Kind::Map) {
            Vec::new()
        } else {
            ops_for_subtype(&f.sub_type).to_vec()
        };
        plan.sortable = !plan.credential;
        out.push(plan);
    }
    Ok(out)
}

// ---- rules across members --------------------------------------------------------------

/// The comparison class of two fields, when a comparison between them has a sound meaning:
/// numbers compare with each other; text, temporals and durations only with their own kind
/// and the same `@localTime`; booleans, enums, UUIDs, URIs and addresses only test equality.
/// Anything else is skipped, never rejected, as in every port.
fn pair_class(a: &FieldPlan, b: &FieldPlan, op: CmpOp) -> Option<Class> {
    if a.array || b.array {
        return None;
    }
    if a.kind.is_numeric() && b.kind.is_numeric() {
        return Some(numeric_class(&[a.kind, b.kind], false));
    }
    if a.kind != b.kind || a.local_time != b.local_time {
        return None;
    }
    if a.kind.is_ordered() || (op.is_equality() && a.kind.is_equality_only()) {
        return own_class(a.kind);
    }
    None
}

fn numeric_class(kinds: &[Kind], fractional_literal: bool) -> Class {
    if kinds.contains(&Kind::Decimal) {
        Class::Decimal
    } else if fractional_literal || kinds.iter().any(|k| k.is_float()) {
        Class::Float
    } else {
        Class::Int
    }
}

/// The class a kind is compared in against its own kind.
fn own_class(kind: Kind) -> Option<Class> {
    Some(match kind {
        Kind::Int | Kind::Long | Kind::Currency => Class::Int,
        Kind::Double | Kind::Float => Class::Float,
        Kind::Decimal => Class::Decimal,
        Kind::String | Kind::Date | Kind::Uri => Class::Text,
        Kind::Time => Class::Time,
        Kind::Timestamp => Class::Instant,
        Kind::Duration => Class::Duration,
        Kind::Boolean => Class::Bool,
        Kind::Enum => Class::Symbol,
        Kind::Uuid => Class::Uuid,
        Kind::Inet => Class::Address,
        Kind::Object | Kind::Map => return None,
    })
}

fn is_numeric_text(text: &str) -> bool {
    let body = text.strip_prefix('-').unwrap_or(text);
    let (whole, fraction) = match body.split_once('.') {
        Some((w, f)) => (w, Some(f)),
        None => (body, None),
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    digits(whole) && fraction.is_none_or(digits)
}

/// A constant as a value of `class`, or `None` when it is not one.
fn literal(value: &Value, class: Class) -> Option<Literal> {
    match (class, value) {
        (Class::Bool, Value::Bool(b)) => Some(Literal::Bool(*b)),
        (Class::Int, Value::Number(n)) => n.as_i64().map(Literal::Int),
        (Class::Float, Value::Number(n)) => n.as_f64().map(Literal::Float),
        (Class::Decimal, Value::Number(n)) => Some(Literal::Decimal(n.to_string())),
        (Class::Duration, Value::String(s)) => Duration::parse(s)
            .ok()
            .map(|d| Literal::Duration(d.nanos())),
        (Class::Uuid, Value::String(s)) => Some(Literal::Str(s.to_ascii_lowercase())),
        (
            Class::Text | Class::Time | Class::Instant | Class::Symbol | Class::Address,
            Value::String(s),
        ) => Some(Literal::Str(s.clone())),
        _ => None,
    }
}

/// An `@equals` literal, which the model writes as text and the gating field types.
fn equals_literal(raw: &Value, when: &FieldPlan) -> Option<(Class, Literal)> {
    let text = raw.as_str().map_or_else(|| raw.to_string(), str::to_string);
    let class = own_class(when.kind)?;
    let lit = match class {
        Class::Bool => Literal::Bool(matches!(text.as_str(), "true" | "1" | "TRUE")),
        Class::Int if is_numeric_text(&text) => match text.parse::<i64>() {
            Ok(n) => Literal::Int(n),
            // A fraction can never equal a whole number: the gate never opens.
            Err(_) => return None,
        },
        Class::Float if is_numeric_text(&text) => Literal::Float(text.parse().ok()?),
        Class::Decimal if is_numeric_text(&text) => Literal::Decimal(text),
        Class::Int | Class::Float | Class::Decimal => return None,
        Class::Duration => Literal::Duration(Duration::parse(&text).ok()?.nanos()),
        Class::Uuid => Literal::Str(text.to_ascii_lowercase()),
        _ => Literal::Str(text),
    };
    Some((class, lit))
}

struct Lowering<'a> {
    fields: &'a [FieldPlan],
    /// Whether a member of the create body may be read: the rule is about that body.
    in_body: &'a dyn Fn(usize) -> bool,
}

impl Lowering<'_> {
    fn field(&self, name: &str) -> Option<usize> {
        let at = self.fields.iter().position(|f| f.wire == name)?;
        (self.in_body)(at).then_some(at)
    }

    /// Every field a value node reads.
    fn fields_of(&self, node: &Value, out: &mut Vec<usize>) -> Option<()> {
        if let Some(name) = node.get(ATTR_FIELD).and_then(Value::as_str) {
            out.push(self.field(name)?);
        } else if let Some(args) = node.get("args").and_then(Value::as_array) {
            for a in args {
                self.fields_of(a, out)?;
            }
        }
        Some(())
    }

    fn operand(&self, node: &Value, class: Class) -> Option<Operand> {
        if let Some(name) = node.get(ATTR_FIELD).and_then(Value::as_str) {
            return self.field(name).map(Operand::Field);
        }
        if let Some(value) = node.get("value") {
            return literal(value, class).map(Operand::Value);
        }
        if node.get("fn").and_then(Value::as_str) == Some("coalesce") {
            let args = node.get("args")?.as_array()?;
            return args
                .iter()
                .map(|a| self.operand(a, class))
                .collect::<Option<Vec<_>>>()
                .map(Operand::Coalesce);
        }
        None
    }

    /// A condition, or `None` when it reads a member the body lacks or compares what has
    /// no sound comparison: the whole rule is then left to the database.
    fn condition(&self, node: &Value) -> Option<Cond> {
        let op = node.get(ATTR_OP)?.as_str()?;
        if let Some(cmp) = CmpOp::of(op) {
            let (left, right) = (node.get(ATTR_LEFT)?, node.get(ATTR_RIGHT)?);
            let mut read = Vec::new();
            self.fields_of(left, &mut read)?;
            self.fields_of(right, &mut read)?;
            let mut class = None;
            for (i, &a) in read.iter().enumerate() {
                for &b in &read[i + 1..] {
                    class = Some(pair_class(&self.fields[a], &self.fields[b], cmp)?);
                }
            }
            let kinds: Vec<Kind> = read.iter().map(|&i| self.fields[i].kind).collect();
            let class = match (class, kinds.first()) {
                // Several numbers: the widest of them all decides, and a constant with a
                // fraction makes whole numbers compare as floats.
                (Some(Class::Int | Class::Float | Class::Decimal), _) | (None, Some(_))
                    if kinds.iter().all(|k| k.is_numeric()) =>
                {
                    numeric_class(&kinds, has_fraction(left) || has_fraction(right))
                }
                (Some(c), _) => c,
                (None, Some(&k)) => {
                    let f = &self.fields[read[0]];
                    if f.array || !(k.is_ordered() || (cmp.is_equality() && k.is_equality_only())) {
                        return None;
                    }
                    own_class(k)?
                }
                // Two constants: a comparison of the model with itself. Left to the database.
                (None, None) => return None,
            };
            return Some(Cond::Compare {
                op: cmp,
                class,
                left: self.operand(left, class)?,
                right: self.operand(right, class)?,
            });
        }
        match op {
            "isNull" | "isNotNull" => {
                let arg = self.presence_operand(node.get("arg")?)?;
                Some(if op == "isNull" {
                    Cond::IsNull(arg)
                } else {
                    Cond::IsNotNull(arg)
                })
            }
            "not" => self
                .condition(node.get("arg")?)
                .map(|c| Cond::Not(Box::new(c))),
            "and" | "or" => {
                let parts = node
                    .get("args")?
                    .as_array()?
                    .iter()
                    .map(|a| self.condition(a))
                    .collect::<Option<Vec<_>>>()?;
                Some(if op == "and" {
                    Cond::All(parts)
                } else {
                    Cond::Any(parts)
                })
            }
            _ => None,
        }
    }

    /// An operand that is only tested for presence, so its class does not matter.
    fn presence_operand(&self, node: &Value) -> Option<Operand> {
        if let Some(name) = node.get(ATTR_FIELD).and_then(Value::as_str) {
            return self.field(name).map(Operand::Field);
        }
        if node.get("value").is_some() {
            return Some(Operand::Value(Literal::Bool(true)));
        }
        let args = node.get("args")?.as_array()?;
        args.iter()
            .map(|a| self.presence_operand(a))
            .collect::<Option<Vec<_>>>()
            .map(Operand::Coalesce)
    }
}

fn has_fraction(node: &Value) -> bool {
    match node.get("value") {
        Some(Value::Number(n)) => n.as_i64().is_none(),
        Some(_) => false,
        None => node
            .get("args")
            .and_then(Value::as_array)
            .is_some_and(|args| args.iter().any(has_fraction)),
    }
}

/// The object-level `validator.*` rules of a create body. A rule that names a member the
/// body does not carry, an array, or a pair with no sound comparison is skipped whole.
fn cross_rules(tree: &Tree, obj: NodeId, fields: &[FieldPlan]) -> Vec<CrossRule> {
    let in_body = |at: usize| fields[at].create != Presence::Absent && !fields[at].array;
    let lower = Lowering {
        fields,
        in_body: &in_body,
    };
    let mut rules = Vec::new();
    for &v in tree.children(obj).iter() {
        let n = tree.node(v);
        if n.type_name != TYPE_VALIDATOR {
            continue;
        }
        let named = |attr: &str| str_attr(tree, v, attr).and_then(|name| lower.field(name));
        let gate = || {
            let field = named(ATTR_FIELD)?;
            let when = named(ATTR_WHEN)?;
            let (class, equals) = equals_literal(tree.attr(v, ATTR_EQUALS)?, &fields[when])?;
            Some((field, when, class, equals))
        };
        let set = || {
            let names = names_attr(tree, v, ATTR_FIELDS);
            let found: Vec<usize> = names.iter().filter_map(|name| lower.field(name)).collect();
            (found.len() == names.len() && !found.is_empty()).then_some(found)
        };
        let kind = match n.sub_type.as_str() {
            "comparison" => (|| {
                let (left, right) = (named(ATTR_LEFT)?, named(ATTR_RIGHT)?);
                let op = CmpOp::of(str_attr(tree, v, ATTR_OP)?)?;
                let class = pair_class(&fields[left], &fields[right], op)?;
                Some(CrossKind::Comparison {
                    left,
                    op,
                    right,
                    class,
                })
            })(),
            "requiredWhen" => gate().map(|(field, when, class, equals)| CrossKind::RequiredWhen {
                field,
                when,
                class,
                equals,
            }),
            "presentIff" => gate().map(|(field, when, class, equals)| CrossKind::PresentIff {
                field,
                when,
                class,
                equals,
            }),
            "atLeastOne" => set().map(|fields| CrossKind::AtLeastOne { fields }),
            "exactlyOne" => set().map(|fields| CrossKind::ExactlyOne { fields }),
            _ => None,
        };
        let Some(kind) = kind else { continue };
        let condition = match tree.attr(v, ATTR_CONDITION) {
            None => None,
            Some(node) => match lower.condition(node) {
                Some(c) => Some(c),
                None => continue,
            },
        };
        rules.push(CrossRule {
            name: n.name.clone(),
            kind,
            condition,
        });
    }
    rules
}

/// Tarjan's algorithm: the component number of every node.
fn strongly_connected(adjacency: &[Vec<usize>]) -> Vec<usize> {
    struct State<'a> {
        adjacency: &'a [Vec<usize>],
        index: Vec<Option<usize>>,
        low: Vec<usize>,
        on_stack: Vec<bool>,
        stack: Vec<usize>,
        next: usize,
        component: Vec<usize>,
        components: usize,
    }
    fn connect(s: &mut State<'_>, v: usize) {
        s.index[v] = Some(s.next);
        s.low[v] = s.next;
        s.next += 1;
        s.stack.push(v);
        s.on_stack[v] = true;
        for k in 0..s.adjacency[v].len() {
            let w = s.adjacency[v][k];
            match s.index[w] {
                None => {
                    connect(s, w);
                    s.low[v] = s.low[v].min(s.low[w]);
                }
                Some(wi) if s.on_stack[w] => s.low[v] = s.low[v].min(wi),
                Some(_) => {}
            }
        }
        if Some(s.low[v]) == s.index[v] {
            while let Some(w) = s.stack.pop() {
                s.on_stack[w] = false;
                s.component[w] = s.components;
                if w == v {
                    break;
                }
            }
            s.components += 1;
        }
    }
    let n = adjacency.len();
    let mut s = State {
        adjacency,
        index: vec![None; n],
        low: vec![0; n],
        on_stack: vec![false; n],
        stack: Vec::new(),
        next: 0,
        component: vec![0; n],
        components: 0,
    };
    for v in 0..n {
        if s.index[v].is_none() {
            connect(&mut s, v);
        }
    }
    s.component
}

/// The Cargo dependency specifier of `dep`: its configured source when `external` names it (a
/// provided crate), else the path of the generated sibling crate.
pub fn dep_spec(external: &BTreeMap<String, String>, dep: &str) -> String {
    external
        .get(dep)
        .cloned()
        .unwrap_or_else(|| sibling_dep(dep))
}

/// Resolve an externally-provided type (`@provided` enum or value object) against
/// `"providedPackages"` in `metaobjects.config.json`. Stops with a clear error naming the type
/// and its declaring package when the setting or package entry is missing.
fn resolve_provided_type(
    provided: Option<&ProvidedPackages>,
    kind: &str,
    node: NodeId,
    name: &str,
    package: &str,
    type_name: &str,
    external_deps: &mut BTreeMap<String, String>,
) -> Result<TypeRef, GenError> {
    let pkg_label = if package.is_empty() {
        "the root package".to_string()
    } else {
        format!("package \"{package}\"")
    };
    let Some(cfg) =
        provided.and_then(|p| p.packages.get(package).map(|entry| (entry, &p.dep_prefix)))
    else {
        return Err(unsupported(format!(
            "provided {kind} \"{name}\" ({pkg_label}) is marked @provided, but \"{PROVIDED_PACKAGES_KEY}\" \
             in {GENERATOR_LIST_FILE} has no entry for package \"{package}\". Add an entry for \"{package}\" \
             under \"{PROVIDED_PACKAGES_KEY}\" (with \"crate\" and one of \"path\", \"workspace\": true, or \"version\")."
        )));
    };
    let (entry, dep_prefix) = cfg;
    let spec = entry.cargo_dep(dep_prefix);
    if let Some(other) = external_deps.insert(entry.crate_name.clone(), spec.clone())
        && other != spec
    {
        return Err(unsupported(format!(
            "\"{PROVIDED_PACKAGES_KEY}\" in {GENERATOR_LIST_FILE} maps the crate \"{}\" to two dependency \
             sources, {other} and {spec}; give every entry for one crate the same source",
            entry.crate_name
        )));
    }
    Ok(TypeRef {
        crate_name: entry.crate_name.clone(),
        module: entry.module.clone(),
        type_name: type_name.to_string(),
        provided: Some(node),
    })
}

/// Plan a `@provided` value object's fields and rules so consuming structs can run model
/// validation over the external type without requiring it to implement `.validate()`.
#[allow(clippy::too_many_arguments)]
fn plan_provided_vo(
    tree: &Tree,
    root: NodeId,
    index: &ObjectIndex,
    structs: &[StructPlan],
    by_node: &HashMap<NodeId, usize>,
    node: NodeId,
    provided_packages: Option<&ProvidedPackages>,
    shared: &mut BTreeMap<NodeId, TypeRef>,
    external_deps: &mut BTreeMap<String, String>,
    provided_structs: &mut Vec<ProvidedStructPlan>,
    provided_by_node: &mut HashMap<NodeId, usize>,
    visiting: &mut HashSet<NodeId>,
) -> Result<TypeRef, GenError> {
    if let Some(&idx) = provided_by_node.get(&node) {
        return Ok(provided_structs[idx].type_ref.clone());
    }
    let n = tree.node(node);
    let pkg = tree.effective_package(node);
    let type_name = type_ident(&n.name);
    let type_ref = resolve_provided_type(
        provided_packages,
        "value object",
        node,
        &n.name,
        &pkg,
        &type_name,
        external_deps,
    )?;
    if !visiting.insert(node) {
        return Ok(type_ref);
    }

    let owner_key = tree.resolution_key(node);
    let mut fields: Vec<FieldPlan> = Vec::new();
    for &f in tree.children(node).iter() {
        let fnode = tree.node(f);
        if fnode.type_name != TYPE_FIELD {
            continue;
        }
        let what = format!("{owner_key}.{}", fnode.name);
        let kind = Kind::of(&fnode.sub_type).ok_or_else(|| {
            unsupported(format!(
                "{what} has the field subtype {}, which has no Rust mapping",
                fnode.sub_type
            ))
        })?;
        let lenient = bool_attr(tree, f, ATTR_LENIENT);
        let array = tree.resolved_is_array(f);
        let ty = match kind {
            Kind::Enum => {
                if let Some(decl) = shared_enum_declaration(tree, root, f) {
                    if tree
                        .own_attr(decl, ATTR_PROVIDED)
                        .and_then(|a| a.value.as_bool())
                        == Some(true)
                    {
                        let epkg = tree.effective_package(decl);
                        let ename = type_ident(&tree.node(decl).name);
                        Ty::Ref(resolve_provided_type(
                            provided_packages,
                            "enum",
                            decl,
                            &tree.node(decl).name,
                            &epkg,
                            &ename,
                            external_deps,
                        )?)
                    } else {
                        let target = shared.entry(decl).or_insert_with(|| {
                            TypeRef::generated(
                                crate_name(&tree.effective_package(decl)),
                                type_ident(&tree.node(decl).name),
                            )
                        });
                        Ty::Ref(target.clone())
                    }
                } else {
                    // Inline enum inside a provided value object: the external struct holds
                    // text, which validation holds to the declared members.
                    Ty::Str
                }
            }
            Kind::Object => {
                if let Some(pnode) = index
                    .ref_target(tree, f, ATTR_OBJECT_REF)
                    .filter(|&t| is_provided_value_object(tree, t))
                {
                    Ty::Ref(plan_provided_vo(
                        tree,
                        root,
                        index,
                        structs,
                        by_node,
                        pnode,
                        provided_packages,
                        shared,
                        external_deps,
                        provided_structs,
                        provided_by_node,
                        visiting,
                    )?)
                } else if let Some(target) = bound_struct(index, by_node, tree, f) {
                    Ty::Ref(TypeRef::generated(
                        structs[target].crate_name.clone(),
                        structs[target].type_name.clone(),
                    ))
                } else {
                    let r = str_attr(tree, f, ATTR_OBJECT_REF).unwrap_or("");
                    return Err(unsupported(format!(
                        "{what} refers to {r}, which is not a concrete entity or value object"
                    )));
                }
            }
            Kind::Map => {
                let value = if let Some(r) = str_attr(tree, f, ATTR_OBJECT_REF) {
                    if let Some(pnode) = index
                        .ref_target(tree, f, ATTR_OBJECT_REF)
                        .filter(|&t| is_provided_value_object(tree, t))
                    {
                        Ty::Ref(plan_provided_vo(
                            tree,
                            root,
                            index,
                            structs,
                            by_node,
                            pnode,
                            provided_packages,
                            shared,
                            external_deps,
                            provided_structs,
                            provided_by_node,
                            visiting,
                        )?)
                    } else if let Some(target) = bound_struct(index, by_node, tree, f) {
                        Ty::Ref(TypeRef::generated(
                            structs[target].crate_name.clone(),
                            structs[target].type_name.clone(),
                        ))
                    } else {
                        return Err(unsupported(format!(
                            "{what} is a map of {r}, which is not a concrete entity or value object"
                        )));
                    }
                } else {
                    let vt = str_attr(tree, f, ATTR_VALUE_TYPE).unwrap_or("string");
                    Kind::of(vt).and_then(|k| scalar(k, false)).ok_or_else(|| {
                        unsupported(format!(
                            "{what} is a map with the unsupported @valueType {vt}"
                        ))
                    })?
                };
                Ty::Map(Box::new(value))
            }
            other => scalar(other, lenient).expect("every scalar kind has a type"),
        };
        let array = array && kind != Kind::Map;
        let required = bool_attr(tree, f, ATTR_REQUIRED);
        let mut rules = field_rules(tree, f, kind, array, required, lenient, &[]);
        if kind == Kind::Enum && ty == Ty::Str {
            rules.one_of = enum_members(tree, f, &what)?;
        }
        fields.push(FieldPlan {
            node: f,
            wire: fnode.name.clone(),
            ident: field_ident(&fnode.name),
            ty,
            kind,
            array,
            optional: !required,
            boxed: false,
            doc: str_attr(tree, f, ATTR_DESCRIPTION).map(str::to_string),
            required,
            primary: false,
            credential: is_credential(tree, f),
            local_time: bool_attr(tree, f, ATTR_LOCAL_TIME),
            create: Presence::Absent,
            patch: false,
            patch_not_null: false,
            rules,
            create_rules: Rules::default(),
            patch_rules: Rules::default(),
            filter_ops: Vec::new(),
            sortable: false,
        });
    }
    check_fields(&owner_key, &fields)?;
    for f in &fields {
        for source in f.rules.pattern.iter().chain(f.rules.extra_patterns.iter()) {
            if let Err(e) = Pattern::parse(source) {
                return Err(unsupported(format!(
                    "{owner_key}.{}: the validator.regex pattern {source:?} uses a construct the generated matcher does not support ({e})",
                    f.wire
                )));
            }
        }
    }
    let cross = cross_rules(tree, node, &fields);
    visiting.remove(&node);
    let idx = provided_structs.len();
    provided_structs.push(ProvidedStructPlan {
        node,
        key: owner_key,
        package: pkg,
        name: n.name.clone(),
        type_name,
        type_ref: type_ref.clone(),
        fields,
        cross,
    });
    provided_by_node.insert(node, idx);
    Ok(type_ref)
}

// The shipped Mustache templates of the `metamodel-docs` generator, reached through the
// engine surface so an owned copy of that generator reads them without a path into this crate.
pub use crate::metamodel_templates::{shipped_provider_descriptions, shipped_template};

// The docs page builders of the `requirements` and `agent-docs` generators (rows, page data and
// the rendered pages, read off the docs view), reached through the same surface.
pub use crate::docs_pages::{
    DocsTemplates, agent_requirements_page, agent_schema_page, has_migrate, requirements_toon_page,
    view_of,
};
