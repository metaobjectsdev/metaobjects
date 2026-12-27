//! Providers: the units that register vocabulary into a [`TypeRegistry`].
//!
//! The metamodel itself is data. Every port reads the same `spec/metamodel/*.json`
//! provider definitions, so the vocabulary cannot drift between languages; this
//! module embeds byte-identical copies of those files from `data/metamodel/` at
//! compile time (`tests/vendored_data_parity.rs` holds them to the source) and
//! lowers them exactly as the TypeScript reference does (`provider-data.ts`,
//! `core-types.ts`).
//!
//! An attr entry may carry the reference facet (`ref`, `spec/metamodel-definitions.md`).
//! The reader refuses a facet the format does not allow, or one on a structural child,
//! and lowers a valid one onto [`AttrSchema::reference`] for the loader to enforce.
//! The name facet (`names`) is read the same way, onto [`AttrSchema::names`].

use std::collections::HashSet;
use std::sync::OnceLock;

use serde_json::Value;

use crate::errors::{
    ERR_PROVIDER_DEPENDENCY_CYCLE, ERR_PROVIDER_DUPLICATE_ID, ERR_PROVIDER_MISSING_DEPENDENCY,
    MetaError,
};
use crate::registry::{
    AttrSchema, ChildRule, ChildSubType, NameFacet, ReferenceFacet, SUBTYPE_BASE, TypeDefinition,
    TypeRegistry, WILDCARD,
};

pub const CORE_TYPES_ID: &str = "metaobjects-core-types";
pub const DB_ID: &str = "metaobjects-db";
pub const DOCUMENTATION_ID: &str = "metaobjects-documentation";
pub const REPORTING_ID: &str = "metaobjects-reporting";
pub const REQUIREMENTS_ID: &str = "metaobjects-requirements";
pub const SYSTEMS_CORE_ID: &str = "metaobjects-systems-core";
pub const SCREENS_ID: &str = "metaobjects-screens";
pub const RENAMES_ID: &str = "metaobjects-renames";
pub const RULES_ID: &str = "metaobjects-rules";
pub const VIEW_EXPRESSIONS_ID: &str = "metaobjects-view-expressions";
pub const PROMPT_ID: &str = "metaobjects-prompt";
pub const UI_ID: &str = "metaobjects-ui";
pub const UI_WEB_ID: &str = "metaobjects-ui-web";

/// A provider: an id, the providers it builds on, and what it registers.
#[derive(Clone)]
pub struct Provider {
    pub id: String,
    pub dependencies: Vec<String>,
    pub description: String,
    pub register: fn(&mut TypeRegistry) -> Result<(), MetaError>,
}

/// Two providers are equal when they declare the same thing and run the same function.
impl PartialEq for Provider {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
            && self.dependencies == other.dependencies
            && self.description == other.description
            && std::ptr::fn_addr_eq(self.register, other.register)
    }
}

impl Eq for Provider {}

impl std::fmt::Debug for Provider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Provider")
            .field("id", &self.id)
            .field("dependencies", &self.dependencies)
            .finish()
    }
}

impl Provider {
    pub fn new(
        id: &str,
        dependencies: &[&str],
        description: &str,
        register: fn(&mut TypeRegistry) -> Result<(), MetaError>,
    ) -> Self {
        Self {
            id: id.to_string(),
            dependencies: dependencies.iter().map(|d| d.to_string()).collect(),
            description: description.to_string(),
            register,
        }
    }
}

// --- the embedded metamodel ---------------------------------------------------

macro_rules! spec {
    ($name:literal) => {
        (
            $name,
            include_str!(concat!("../data/metamodel/", $name, ".json")),
        )
    };
}

/// The core families, in the order the core provider registers them.
const CORE_FAMILIES: &[(&str, &str)] = &[
    spec!("object"),
    spec!("field"),
    spec!("attr"),
    spec!("validator"),
    spec!("view"),
    spec!("layout"),
    spec!("source"),
    spec!("origin"),
    spec!("template"),
    spec!("identity"),
    spec!("relationship"),
    spec!("index"),
];

const RULES_FAMILIES: &[(&str, &str)] = &[spec!("api"), spec!("transition")];
const REPORTING_SPEC: (&str, &str) = spec!("reporting");
const REQUIREMENT_SPEC: (&str, &str) = spec!("requirement");
const SYSTEMS_SPEC: (&str, &str) = spec!("systems");
const SCREENS_SPEC: (&str, &str) = spec!("screens");
const RENAMES_SPEC: (&str, &str) = spec!("renames");
const VIEW_EXPRESSIONS_SPEC: (&str, &str) = spec!("view-expressions");
const DB_SPEC: (&str, &str) = spec!("db");
const DOCUMENTATION_SPEC: (&str, &str) = spec!("documentation");
const PROMPT_SPEC: (&str, &str) = spec!("prompt");
const UI_SPEC: (&str, &str) = spec!("ui");
const UI_WEB_SPEC: (&str, &str) = spec!("ui-web");

/// Every embedded provider definition as `(file stem, JSON text)`, in the order the
/// metamodel reference builder walks them (first declarer of an attr wins, so the order
/// is part of the contract: `metamodel_docs::build_pages`).
pub const DEFINITION_SOURCES: &[(&str, &str)] = &[
    spec!("field"),
    spec!("object"),
    spec!("attr"),
    spec!("validator"),
    spec!("identity"),
    spec!("index"),
    spec!("relationship"),
    spec!("documentation"),
    spec!("origin"),
    spec!("source"),
    spec!("db"),
    spec!("view"),
    spec!("layout"),
    spec!("ui"),
    spec!("ui-web"),
    spec!("template"),
    spec!("prompt"),
    spec!("api"),
    spec!("transition"),
    spec!("view-expressions"),
    spec!("reporting"),
    spec!("requirement"),
    spec!("systems"),
    spec!("screens"),
    spec!("renames"),
];

/// One child entry of a provider definition: an attr, or a structural child rule.
#[derive(Debug, Clone)]
struct ChildDef {
    type_name: String,
    sub_type: Option<ChildSubType>,
    name: String,
    min: i64,
    max: Option<i64>,
    named: Option<bool>,
    description: Option<String>,
    rules: Option<String>,
    example: Option<String>,
    when_to_use: Option<String>,
    default: Option<Value>,
    allowed_values: Option<Vec<Value>>,
    is_array: Option<bool>,
    ports: Option<Vec<String>>,
    implemented_in: Option<Vec<String>>,
    /// The raw `ref` facet, checked when the child is lowered.
    reference: Option<Value>,
    /// The raw `names` facet, checked when the child is lowered.
    names: Option<Value>,
}

#[derive(Debug, Clone)]
struct TypeDef {
    type_name: String,
    sub_type: String,
    description: String,
    data_type: Option<String>,
    rules: Option<String>,
    example: Option<String>,
    when_to_use: Option<String>,
    implemented_in: Option<Vec<String>>,
    ports: Option<Vec<String>>,
    children: Vec<ChildDef>,
    parents: Option<Vec<String>>,
    extends_base: bool,
    max_occurs: Option<i64>,
    default_name: Option<String>,
}

#[derive(Debug, Clone)]
struct ExtendDef {
    type_name: String,
    sub_type: ChildSubType,
    children: Vec<ChildDef>,
}

#[derive(Debug, Clone)]
struct ProviderDefinition {
    provider: String,
    types: Vec<TypeDef>,
    extends: Vec<ExtendDef>,
}

fn s(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn strings(v: &Value, key: &str) -> Option<Vec<String>> {
    v.get(key).and_then(Value::as_array).map(|a| {
        a.iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect()
    })
}

fn sub_type_sel(v: Option<&Value>) -> Option<ChildSubType> {
    match v? {
        Value::String(s) => Some(ChildSubType::One(s.clone())),
        Value::Array(a) => Some(ChildSubType::Many(
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
        )),
        _ => None,
    }
}

fn parse_child(v: &Value) -> ChildDef {
    ChildDef {
        type_name: s(v, "type").unwrap_or_default(),
        sub_type: sub_type_sel(v.get("subType")),
        name: s(v, "name").unwrap_or_default(),
        min: v.get("min").and_then(Value::as_i64).unwrap_or(0),
        max: v.get("max").and_then(Value::as_i64),
        named: v.get("named").and_then(Value::as_bool),
        description: s(v, "description"),
        rules: s(v, "rules"),
        example: s(v, "example"),
        when_to_use: s(v, "whenToUse"),
        default: v.get("default").cloned(),
        allowed_values: v.get("allowedValues").and_then(Value::as_array).cloned(),
        is_array: v.get("isArray").and_then(Value::as_bool),
        ports: strings(v, "ports"),
        implemented_in: strings(v, "implementedIn"),
        reference: v.get(REF_KEY).cloned(),
        names: v.get(NAMES_KEY).cloned(),
    }
}

fn children_of(v: &Value) -> Vec<ChildDef> {
    v.get("children")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(parse_child).collect())
        .unwrap_or_default()
}

fn parse_definition(file: &str, raw: &str) -> ProviderDefinition {
    let doc: Value = serde_json::from_str(raw)
        .unwrap_or_else(|e| panic!("spec/metamodel/{file}.json is not valid JSON: {e}"));
    definition_of(&doc)
}

fn definition_of(doc: &Value) -> ProviderDefinition {
    let types = doc
        .get("types")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|t| TypeDef {
                    type_name: s(t, "type").unwrap_or_default(),
                    sub_type: s(t, "subType").unwrap_or_default(),
                    description: s(t, "description").unwrap_or_default(),
                    data_type: s(t, "dataType"),
                    rules: s(t, "rules"),
                    example: s(t, "example"),
                    when_to_use: s(t, "whenToUse"),
                    implemented_in: strings(t, "implementedIn"),
                    ports: strings(t, "ports"),
                    children: children_of(t),
                    parents: strings(t, "parents"),
                    extends_base: t.get("extendsBase").and_then(Value::as_bool) == Some(true),
                    max_occurs: t.get("maxOccurs").and_then(Value::as_i64),
                    default_name: s(t, "defaultName"),
                })
                .collect()
        })
        .unwrap_or_default();
    let extends = doc
        .get("extends")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|e| ExtendDef {
                    type_name: s(e, "type").unwrap_or_default(),
                    sub_type: sub_type_sel(e.get("subType"))
                        .unwrap_or(ChildSubType::One(WILDCARD.to_string())),
                    children: children_of(e),
                })
                .collect()
        })
        .unwrap_or_default();
    ProviderDefinition {
        provider: s(doc, "provider").unwrap_or_default(),
        types,
        extends,
    }
}

/// The parsed definitions, parsed once per process.
struct Definitions {
    core: Vec<ProviderDefinition>,
    rules: Vec<ProviderDefinition>,
    view_expressions: ProviderDefinition,
    reporting: ProviderDefinition,
    requirements: ProviderDefinition,
    systems: ProviderDefinition,
    screens: ProviderDefinition,
    renames: ProviderDefinition,
    db: ProviderDefinition,
    documentation: ProviderDefinition,
    prompt: ProviderDefinition,
    ui: ProviderDefinition,
    ui_web: ProviderDefinition,
}

fn definitions() -> &'static Definitions {
    static DEFS: OnceLock<Definitions> = OnceLock::new();
    DEFS.get_or_init(|| {
        let p = |(name, raw): (&str, &str)| parse_definition(name, raw);
        Definitions {
            core: CORE_FAMILIES.iter().map(|f| p(*f)).collect(),
            rules: RULES_FAMILIES.iter().map(|f| p(*f)).collect(),
            view_expressions: p(VIEW_EXPRESSIONS_SPEC),
            reporting: p(REPORTING_SPEC),
            requirements: p(REQUIREMENT_SPEC),
            systems: p(SYSTEMS_SPEC),
            screens: p(SCREENS_SPEC),
            renames: p(RENAMES_SPEC),
            db: p(DB_SPEC),
            documentation: p(DOCUMENTATION_SPEC),
            prompt: p(PROMPT_SPEC),
            ui: p(UI_SPEC),
            ui_web: p(UI_WEB_SPEC),
        }
    })
}

// --- lowering -------------------------------------------------------------------

const ATTR_CHILD_TYPE: &str = "attr";

/// The child-entry key that carries the reference facet.
const REF_KEY: &str = "ref";
/// The child-entry key that carries the name facet, and the facet's one key.
const NAMES_KEY: &str = "names";
const NAME_FORM_KEY: &str = "form";
/// The only attr value type a reference or a name may have.
const STRING_VALUE_TYPE: &str = "string";
/// The facet's keys, in the format's order.
const FACET_KEYS: &[&str] = &[
    "targetType",
    "targetSubTypes",
    "fieldPath",
    "sameSystem",
    "within",
    "errorCode",
    "wrongSystemCode",
];
const TARGET_TYPE_RULE: &str =
    "targetType must name one type, or list two or more distinct types, never \"*\"";
const SUB_TYPES_RULE: &str =
    "targetSubTypes must be a non-empty list of distinct subtype names, never \"*\"";

fn facet_error(provider: &str, kind: &str, name: &str, key: &str, why: &str) -> MetaError {
    MetaError::unknown(format!(
        "provider definition ({provider}): {kind} \"{name}\" on \"{key}\" has an invalid reference facet: {why}."
    ))
}

/// A loader error code, as a facet names one: `ERR_` then upper case, digits and `_`.
fn is_loader_code(code: &str) -> bool {
    code.strip_prefix("ERR_").is_some_and(|rest| {
        !rest.is_empty()
            && rest
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
    })
}

/// Read an attr entry's reference facet, refusing a facet the format does not allow
/// (`spec/metamodel-definitions.md`, "The reference facet"; the JSON schema states the
/// same rules). Mirrors the TypeScript `toReferenceFacet`.
fn to_reference_facet(
    provider: &str,
    key: &str,
    child: &ChildDef,
    raw: &Value,
) -> Result<ReferenceFacet, MetaError> {
    let fail = |why: &str| facet_error(provider, ATTR_CHILD_TYPE, &child.name, key, why);
    let Value::Object(r) = raw else {
        return Err(fail("ref must be an object"));
    };
    if let Some(unknown) = r.keys().find(|k| !FACET_KEYS.contains(&k.as_str())) {
        return Err(fail(&format!("unknown key \"{unknown}\"")));
    }
    let value_type = match &child.sub_type {
        Some(ChildSubType::One(t)) => Some(t.as_str()),
        _ => None,
    };
    if value_type != Some(STRING_VALUE_TYPE) {
        return Err(fail(&format!(
            "only a string attr may be a reference (this one is \"{}\")",
            value_type.unwrap_or("")
        )));
    }
    let target_types = match r.get("targetType") {
        Some(Value::String(t)) if !t.is_empty() && t != WILDCARD => vec![t.clone()],
        Some(Value::Array(items)) if items.len() >= 2 => {
            let mut list: Vec<String> = Vec::new();
            for item in items {
                match item.as_str() {
                    Some(t) if !t.is_empty() && t != WILDCARD && !list.iter().any(|l| l == t) => {
                        list.push(t.to_string());
                    }
                    _ => return Err(fail(TARGET_TYPE_RULE)),
                }
            }
            list
        }
        _ => return Err(fail(TARGET_TYPE_RULE)),
    };
    let target_sub_types = match r.get("targetSubTypes") {
        None => None,
        Some(Value::Array(items)) => {
            let mut list: Vec<String> = Vec::new();
            for item in items {
                match item.as_str() {
                    Some(sub)
                        if !sub.is_empty() && sub != WILDCARD && !list.iter().any(|l| l == sub) =>
                    {
                        list.push(sub.to_string());
                    }
                    _ => return Err(fail(SUB_TYPES_RULE)),
                }
            }
            if list.is_empty() {
                return Err(fail(SUB_TYPES_RULE));
            }
            Some(list)
        }
        Some(_) => return Err(fail(SUB_TYPES_RULE)),
    };
    let opt_bool = |k: &str| -> Result<bool, MetaError> {
        match r.get(k) {
            None => Ok(false),
            Some(Value::Bool(b)) => Ok(*b),
            Some(_) => Err(fail(&format!("{k} must be a boolean"))),
        }
    };
    let field_path = opt_bool("fieldPath")?;
    let same_system = opt_bool("sameSystem")?;
    if field_path && same_system {
        return Err(fail("fieldPath and sameSystem cannot both be true"));
    }
    let within = match r.get("within") {
        None => None,
        Some(Value::String(w)) if !w.is_empty() => Some(w.clone()),
        Some(_) => return Err(fail("within must name another attribute of the same type")),
    };
    if within.is_some() && (field_path || same_system) {
        return Err(fail("within cannot be used with fieldPath or sameSystem"));
    }
    let opt_code = |k: &str| -> Result<Option<String>, MetaError> {
        match r.get(k) {
            None => Ok(None),
            Some(Value::String(c)) if is_loader_code(c) => Ok(Some(c.clone())),
            Some(_) => Err(fail(&format!(
                "{k} must be a loader code (ERR_ and upper case)"
            ))),
        }
    };
    let error_code = opt_code("errorCode")?;
    let wrong_system_code = opt_code("wrongSystemCode")?;
    if same_system != wrong_system_code.is_some() {
        return Err(fail(
            "wrongSystemCode is present exactly when sameSystem is true",
        ));
    }
    Ok(ReferenceFacet {
        target_types,
        target_sub_types,
        field_path,
        same_system,
        within,
        error_code,
        wrong_system_code,
    })
}

/// True for labels (a letter, then letters and digits) joined by dots.
fn is_name_form(form: &str) -> bool {
    form.split('.').all(|label| {
        label.starts_with(|c: char| c.is_ascii_alphabetic())
            && label.chars().all(|c| c.is_ascii_alphanumeric())
    })
}

/// Read an attr entry's name facet, refusing one the format does not allow
/// (`spec/metamodel-definitions.md`, "The name facet"). Mirrors the TypeScript `toNameFacet`.
fn to_name_facet(
    provider: &str,
    key: &str,
    child: &ChildDef,
    raw: &Value,
) -> Result<NameFacet, MetaError> {
    let fail = |why: &str| {
        MetaError::unknown(format!(
            "defineProviderFromData({provider}): attr \"{}\" on \"{key}\" has an invalid name facet: {why}.",
            child.name
        ))
    };
    let Value::Object(names) = raw else {
        return Err(fail("names must be an object"));
    };
    if let Some(unknown) = names.keys().find(|k| *k != NAME_FORM_KEY) {
        return Err(fail(&format!("unknown key \"{unknown}\"")));
    }
    let is_string = matches!(&child.sub_type, Some(ChildSubType::One(t)) if t == STRING_VALUE_TYPE);
    if !is_string || child.is_array == Some(true) {
        return Err(fail("only a single-valued string attr may hold a name"));
    }
    if child.reference.is_some() {
        return Err(fail("an attr is a name or a reference, never both"));
    }
    match names.get(NAME_FORM_KEY).and_then(Value::as_str) {
        Some(form) if is_name_form(form) => Ok(NameFacet {
            form: form.to_string(),
        }),
        _ => Err(fail(
            "form must be labels joined by dots, like \"schema.table.column\"",
        )),
    }
}

/// Refuse a structural child that carries `ref` or `names`: only an attr may.
fn refuse_structural_facets(provider: &str, key: &str, child: &ChildDef) -> Result<(), MetaError> {
    if child.reference.is_some() {
        return Err(facet_error(
            provider,
            "child",
            &child.name,
            key,
            "only an attr may be a reference",
        ));
    }
    if child.names.is_some() {
        return Err(MetaError::unknown(format!(
            "defineProviderFromData({provider}): child \"{}\" on \"{key}\" has an invalid name facet: only a single-valued string attr may hold a name.",
            child.name
        )));
    }
    Ok(())
}

fn is_universal(t: &TypeDef) -> bool {
    t.type_name == WILDCARD && t.sub_type == WILDCARD
}

fn validate_cardinality(provider: &str, key: &str, child: &ChildDef) -> Result<(), MetaError> {
    if child.min < 0 {
        return Err(MetaError::unknown(format!(
            "defineProviderFromData({provider}): child \"{}\" on \"{key}\" has min {} < 0.",
            child.name, child.min
        )));
    }
    if let Some(max) = child.max
        && max < child.min
    {
        return Err(MetaError::unknown(format!(
            "defineProviderFromData({provider}): child \"{}\" on \"{key}\" has max {max} < min {}.",
            child.name, child.min
        )));
    }
    if child.type_name == ATTR_CHILD_TYPE && child.max != Some(1) && child.is_array != Some(true) {
        return Err(MetaError::unknown(format!(
            "defineProviderFromData({provider}): attr \"{}\" on \"{key}\" is single-valued (max must be 1; a list-valued attr sets isArray: true).",
            child.name
        )));
    }
    Ok(())
}

fn to_attr_schema(provider: &str, key: &str, child: &ChildDef) -> Result<AttrSchema, MetaError> {
    let value_type = match &child.sub_type {
        None => None,
        Some(ChildSubType::One(s)) => Some(s.clone()),
        Some(ChildSubType::Many(_)) => {
            return Err(MetaError::unknown(format!(
                "defineProviderFromData({provider}): attr \"{}\" on \"{key}\" declares a list subType — an attr's value-type is a single subtype.",
                child.name
            )));
        }
    };
    let reference = child
        .reference
        .as_ref()
        .map(|raw| to_reference_facet(provider, key, child, raw))
        .transpose()?;
    let names = child
        .names
        .as_ref()
        .map(|raw| to_name_facet(provider, key, child, raw))
        .transpose()?;
    Ok(AttrSchema {
        name: child.name.clone(),
        value_type,
        is_array: child.is_array,
        required: child.min >= 1,
        default: child.default.clone(),
        allowed_values: child.allowed_values.clone(),
        ports: child.ports.clone(),
        implemented_in: child.implemented_in.clone(),
        description: child.description.clone().unwrap_or_default(),
        rules: child.rules.clone(),
        example: child.example.clone(),
        when_to_use: child.when_to_use.clone(),
        reference,
        names,
    })
}

fn to_child_rule(child: &ChildDef) -> ChildRule {
    ChildRule {
        child_type: child.type_name.clone(),
        child_sub_type: child
            .sub_type
            .clone()
            .unwrap_or(ChildSubType::One(WILDCARD.to_string())),
        child_name: child.name.clone(),
        min: Some(child.min),
        max: Some(child.max),
        named: child.named,
    }
}

fn child_rule_id(rule: &ChildRule) -> String {
    let sub = match &rule.child_sub_type {
        ChildSubType::One(s) => s.clone(),
        ChildSubType::Many(list) => {
            let mut l = list.clone();
            l.sort();
            l.join("|")
        }
    };
    let max = match rule.max {
        None => String::new(),
        Some(None) => "null".to_string(),
        Some(Some(m)) => m.to_string(),
    };
    format!(
        "{} {} {} {} {} {}",
        rule.child_type,
        sub,
        rule.child_name,
        rule.min.map(|m| m.to_string()).unwrap_or_default(),
        max,
        rule.named.map(|n| n.to_string()).unwrap_or_default()
    )
}

/// Lower a definition's real types (not the universal `*.*` entry) to registry
/// definitions, folding `<type>.base` into subtypes that set `extendsBase`.
fn define_from_data(
    data: &ProviderDefinition,
    registry: Option<&TypeRegistry>,
) -> Result<Vec<TypeDefinition>, MetaError> {
    let real: Vec<&TypeDef> = data.types.iter().filter(|t| !is_universal(t)).collect();
    let mut lowered: Vec<(String, Vec<AttrSchema>, Vec<ChildRule>)> = Vec::new();
    for t in &real {
        let key = format!("{}.{}", t.type_name, t.sub_type);
        let mut attrs = Vec::new();
        let mut rules = Vec::new();
        for child in &t.children {
            validate_cardinality(&data.provider, &key, child)?;
            if child.type_name == ATTR_CHILD_TYPE {
                attrs.push(to_attr_schema(&data.provider, &key, child)?);
            } else {
                refuse_structural_facets(&data.provider, &key, child)?;
                rules.push(to_child_rule(child));
            }
        }
        lowered.push((key, attrs, rules));
    }
    let mut out = Vec::new();
    for (t, (_, own_attrs, own_rules)) in real.iter().zip(lowered.iter()) {
        let mut attributes = own_attrs.clone();
        let mut child_rules = own_rules.clone();
        if t.extends_base && t.sub_type != SUBTYPE_BASE {
            let base_key = format!("{}.{SUBTYPE_BASE}", t.type_name);
            // The base is this definition's own, else one another provider registered.
            let registered = || {
                let b = registry?.find(&t.type_name, SUBTYPE_BASE)?;
                Some((b.attributes.clone(), b.child_rules.clone()))
            };
            let base = lowered
                .iter()
                .find(|(k, _, _)| *k == base_key)
                .map(|(_, a, r)| (a.clone(), r.clone()))
                .or_else(registered);
            if let Some((base_attrs, base_rules)) = base {
                // A subtype that redeclares a base attribute claims it; against a base another
                // provider registered, that is ERR_PROVIDER_ATTR_SHADOW, as in TypeScript and C#.
                // Checked here, before folding, while the subtype's own attributes are known.
                if let Some(reg) =
                    registry.filter(|_| !lowered.iter().any(|(k, _, _)| *k == base_key))
                {
                    for a in own_attrs {
                        if base_attrs.iter().any(|b| b.name == a.name) {
                            reg.check_attr_ownership(&t.type_name, &t.sub_type, &a.name)?;
                        }
                    }
                }
                let mut have: HashSet<String> = attributes.iter().map(|a| a.name.clone()).collect();
                for a in &base_attrs {
                    if have.insert(a.name.clone()) {
                        attributes.push(a.clone());
                    }
                }
                let mut have_rule: HashSet<String> =
                    child_rules.iter().map(child_rule_id).collect();
                for r in &base_rules {
                    if have_rule.insert(child_rule_id(r)) {
                        child_rules.push(r.clone());
                    }
                }
            }
        }
        let mut def = TypeDefinition::new(&t.type_name, &t.sub_type, &t.description);
        def.attributes = attributes;
        def.child_rules = child_rules;
        def.data_type = t.data_type.clone();
        def.parents = t.parents.clone();
        def.rules = t.rules.clone();
        def.example = t.example.clone();
        def.when_to_use = t.when_to_use.clone();
        def.implemented_in = t.implemented_in.clone();
        def.ports = t.ports.clone();
        def.max_occurs = t.max_occurs;
        def.default_name = t.default_name.clone();
        def.extends_base = t.extends_base;
        out.push(def);
    }
    Ok(out)
}

/// Register a provider definition written in the shared `spec/metamodel/*.json` format
/// (its `types` and its `extends`), as the built-in providers register theirs. This is how
/// an application, or a test, adds vocabulary the core does not ship from data: call it
/// inside [`TypeRegistry::run_as_provider`] before sealing the registry.
pub fn apply_provider_definition(
    registry: &mut TypeRegistry,
    definition: &Value,
) -> Result<(), MetaError> {
    apply_definition(registry, &definition_of(definition))
}

fn apply_definition(
    registry: &mut TypeRegistry,
    data: &ProviderDefinition,
) -> Result<(), MetaError> {
    for def in define_from_data(data, Some(registry))? {
        registry.register(def)?;
    }
    if let Some(universal) = data.types.iter().find(|t| is_universal(t)) {
        let key = format!("{}.{}", universal.type_name, universal.sub_type);
        let mut common = Vec::new();
        for child in &universal.children {
            if child.type_name != ATTR_CHILD_TYPE {
                return Err(MetaError::unknown(format!(
                    "applyProviderDefinition({}): the universal \"{key}\" entry may only carry attr children (common attrs); found a structural child \"{}\".",
                    data.provider, child.type_name
                )));
            }
            validate_cardinality(&data.provider, &key, child)?;
            common.push(to_attr_schema(&data.provider, &key, child)?);
        }
        if !common.is_empty() {
            registry.register_common_attrs(common)?;
        }
    }
    for ext in &data.extends {
        let mut attributes = Vec::new();
        let mut child_rules = Vec::new();
        for child in &ext.children {
            validate_cardinality(&data.provider, &ext.type_name, child)?;
            if child.type_name == ATTR_CHILD_TYPE {
                attributes.push(to_attr_schema(&data.provider, &ext.type_name, child)?);
            } else {
                refuse_structural_facets(&data.provider, &ext.type_name, child)?;
                child_rules.push(to_child_rule(child));
            }
        }
        let sub_types = match &ext.sub_type {
            ChildSubType::One(s) if s == WILDCARD => registry.all_sub_types_of(&ext.type_name),
            ChildSubType::One(s) => vec![s.clone()],
            ChildSubType::Many(list) => list.clone(),
        };
        for sub in sub_types {
            registry.extend(
                &ext.type_name,
                &sub,
                attributes.clone(),
                child_rules.clone(),
            )?;
        }
    }
    Ok(())
}

// --- the built-in providers ------------------------------------------------------

fn register_core(registry: &mut TypeRegistry) -> Result<(), MetaError> {
    let mut root = TypeDefinition::new("metadata", "root", "Root metadata document");
    root.child_rules = ["object", "field", "validator", "template"]
        .iter()
        .map(|t| ChildRule::wildcard(t))
        .collect();
    registry.register(root)?;
    for family in &definitions().core {
        for def in define_from_data(family, None)? {
            registry.register(def)?;
        }
    }
    // The core references (relationship.* @objectRef, identity.reference @references,
    // field.object / field.map @objectRef) are reference facets in the vendored
    // data/metamodel definition files, each naming its existing code
    // (spec/metamodel-definitions.md, "Existing references keep their codes").
    registry.set_default_sub_type("metadata", "root")?;
    registry.set_default_sub_type("object", "entity")?;
    registry.register_model_rule(crate::credential_rules::credential_by_view_rule())?;
    registry.register_model_rule(crate::append_only::append_only_cascade_delete_rule())?;
    Ok(())
}

pub fn core_types_provider() -> Provider {
    Provider::new(
        CORE_TYPES_ID,
        &[],
        "Core metaobjects metamodel types and subtypes.",
        register_core,
    )
}

/// The business-rules pack (ADR-0066): `api`, `operation`, `binding`, `transition`,
/// and the child rules that admit them on `metadata.root` and `field.enum`.
pub fn rules_provider() -> Provider {
    Provider::new(
        RULES_ID,
        &[CORE_TYPES_ID],
        "Business rules: declared APIs, operations, bindings and lifecycle transitions.",
        |r| {
            for def in &definitions().rules {
                apply_definition(r, def)?;
            }
            Ok(())
        },
    )
}

/// The reporting pack (FR-044): `object.report`, dimension / measure / segment, and
/// `@segment` on `origin.aggregate` / `origin.first`.
pub fn reporting_provider() -> Provider {
    Provider::new(
        REPORTING_ID,
        &[CORE_TYPES_ID],
        "Reporting: object.report, dimension / measure / segment on an entity, and @segment on origin.aggregate and origin.first.",
        |r| apply_definition(r, &definitions().reporting),
    )
}

/// The requirements pack: `requirement.functional` and `requirement.architectural`.
pub fn requirements_provider() -> Provider {
    Provider::new(
        REQUIREMENTS_ID,
        &[CORE_TYPES_ID],
        "Requirements: requirement.functional and requirement.architectural, declared at the document root and checked by verify.",
        |r| apply_definition(r, &definitions().requirements),
    )
}

/// The systems pack (ADR-0070): organization, system, app, build, resource and role, and the
/// three model rules over them (`apis`, `extracts`, `schedules`; ADR-0070 Amendment 5).
pub fn systems_core_provider() -> Provider {
    Provider::new(
        SYSTEMS_CORE_ID,
        &[CORE_TYPES_ID],
        "Systems: organization, system, app, build, resource and role, declared at the document root with reference-checked owner, runsAs, memberOf and heldBy.",
        |r| {
            apply_definition(r, &definitions().systems)?;
            // ADR-0070 Amendment 5: the whole-model rules `verify` runs over this vocabulary.
            for rule in crate::systems_rules::systems_rules() {
                r.register_model_rule(rule)?;
            }
            Ok(())
        },
    )
}

/// View expressions: `origin.function` and the projection `@union`/`@grain` attrs.
pub fn view_expressions_provider() -> Provider {
    Provider::new(
        VIEW_EXPRESSIONS_ID,
        &[CORE_TYPES_ID],
        "View expressions: function origins and projection unions and grains.",
        |r| apply_definition(r, &definitions().view_expressions),
    )
}

pub fn db_provider() -> Provider {
    Provider::new(
        DB_ID,
        &[CORE_TYPES_ID],
        "DB-domain attributes: column names, indexes and physical column types.",
        |r| {
            apply_definition(r, &definitions().db)?;
            r.register_model_rule(std::sync::Arc::new(
                crate::default_expression::DefaultIsExpressionRule,
            ))
        },
    )
}

pub fn documentation_provider() -> Provider {
    Provider::new(
        DOCUMENTATION_ID,
        &[CORE_TYPES_ID],
        "Universal documentation common attrs accepted on every metatype.",
        |r| apply_definition(r, &definitions().documentation),
    )
}

pub fn prompt_provider() -> Provider {
    Provider::new(
        PROMPT_ID,
        &[CORE_TYPES_ID],
        "Prompt, AI and serialization attributes.",
        |r| apply_definition(r, &definitions().prompt),
    )
}

pub fn ui_provider() -> Provider {
    Provider::new(
        UI_ID,
        &[CORE_TYPES_ID],
        "Filter and sort field markers for generated query surfaces.",
        |r| apply_definition(r, &definitions().ui),
    )
}

pub fn ui_web_provider() -> Provider {
    Provider::new(
        UI_WEB_ID,
        &[CORE_TYPES_ID],
        "Web presentation view attrs.",
        |r| apply_definition(r, &definitions().ui_web),
    )
}

/// The screens pack (ADR-0075): `group.views` (default subtype `group`), `place.page`
/// (default subtype `place`), admitting `place.*` on `metadata.root`, `group.*` on every
/// `object.*`, `validator.*` under every `view.*`, `@opens` on `view.hotlink`,
/// `operation.command` and `transition.action`, and `@confirm` on `operation.command`
/// and `transition.action`.
pub fn screens_provider() -> Provider {
    Provider::new(
        SCREENS_ID,
        &[CORE_TYPES_ID, RULES_ID],
        "Screens (ADR-0075): named view groups (`group.views`) on objects, validators under views, places (`place.page`) at root or nested as steps, `@opens` on places, links and actions, and `@confirm` on actions.",
        |r| {
            apply_definition(r, &definitions().screens)?;
            r.set_default_sub_type("group", "views")?;
            r.set_default_sub_type("place", "page")?;
            Ok(())
        },
    )
}

/// The rename record (ADR-0076): the universal `@renamedFrom` attribute.
pub fn renames_provider() -> Provider {
    Provider::new(
        RENAMES_ID,
        &[CORE_TYPES_ID],
        "The rename record: the universal @renamedFrom attribute, accepted on every metatype.",
        |r| apply_definition(r, &definitions().renames),
    )
}

/// The full built-in set, as the registry manifest is built from it.
pub fn core_providers() -> Vec<Provider> {
    vec![
        core_types_provider(),
        rules_provider(),
        view_expressions_provider(),
        db_provider(),
        documentation_provider(),
        prompt_provider(),
        ui_provider(),
        ui_web_provider(),
        reporting_provider(),
        requirements_provider(),
        systems_core_provider(),
        screens_provider(),
        renames_provider(),
    ]
}

/// Look up a built-in provider by id (`metaobjects-template` is the retired name
/// of the prompt provider, kept because older fixtures still use it).
pub fn builtin_provider(id: &str) -> Option<Provider> {
    if id == "metaobjects-template" {
        return Some(prompt_provider());
    }
    core_providers().into_iter().find(|p| p.id == id)
}

/// Order providers so each follows its dependencies, then run them into a new
/// registry. The registry is returned unsealed; call [`TypeRegistry::seal`].
pub fn compose_registry(providers: &[Provider]) -> Result<TypeRegistry, MetaError> {
    let mut ids = HashSet::new();
    for p in providers {
        if !ids.insert(p.id.as_str()) {
            return Err(MetaError::code(
                ERR_PROVIDER_DUPLICATE_ID,
                format!("composeRegistry: duplicate provider id \"{}\"", p.id),
            ));
        }
    }
    for p in providers {
        for dep in &p.dependencies {
            if !ids.contains(dep.as_str()) {
                return Err(MetaError::code(
                    ERR_PROVIDER_MISSING_DEPENDENCY,
                    format!(
                        "composeRegistry: provider \"{}\" depends on \"{dep}\", which is not in the provider set",
                        p.id
                    ),
                ));
            }
        }
    }
    let mut emitted: HashSet<&str> = HashSet::new();
    let mut ordered: Vec<&Provider> = Vec::new();
    while ordered.len() < providers.len() {
        let next = providers.iter().find(|p| {
            !emitted.contains(p.id.as_str())
                && p.dependencies.iter().all(|d| emitted.contains(d.as_str()))
        });
        let Some(next) = next else {
            let stuck: Vec<&str> = providers
                .iter()
                .filter(|p| !emitted.contains(p.id.as_str()))
                .map(|p| p.id.as_str())
                .collect();
            return Err(MetaError::code(
                ERR_PROVIDER_DEPENDENCY_CYCLE,
                format!(
                    "composeRegistry: dependency cycle among providers [{}]",
                    stuck.join(", ")
                ),
            ));
        };
        emitted.insert(next.id.as_str());
        ordered.push(next);
    }
    let mut registry = TypeRegistry::new();
    for p in ordered {
        registry.note_provider(&p.id, &p.description);
        registry.run_as_provider(&p.id, |r| (p.register)(r))?;
    }
    Ok(registry)
}

/// The built-in providers plus `extra`, composed and sealed: the registry of a project with
/// its own vocabulary. With none, exactly [`default_registry`].
pub fn registry_with(extra: &[Provider]) -> Result<TypeRegistry, MetaError> {
    let mut providers = core_providers();
    providers.extend_from_slice(extra);
    let mut registry = compose_registry(&providers)?;
    registry.seal();
    Ok(registry)
}

/// The built-in registry, sealed: what an application loads metadata with.
pub fn default_registry() -> Result<TypeRegistry, MetaError> {
    registry_with(&[])
}
