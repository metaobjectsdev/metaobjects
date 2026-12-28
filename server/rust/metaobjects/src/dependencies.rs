//! FR-023 metadata dependencies: the committed snapshot a project loads, verified against
//! its lock, and the rules that keep imported metadata out of the project's own output.
//!
//! Node `meta deps sync` is the only writer of `.metaobjects/deps/<name>/<artifact>` and
//! `.metaobjects/deps.lock.json`; this module reads them. Ported from the TypeScript SDK
//! (`sdk/src/dependencies.ts`, `sdk/src/memory.ts`) and Python's
//! `config/dependencies.py`; `fixtures/dependency-conformance/` pins the behaviour.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use saphyr::LoadableYamlNode;
use serde_json::{Map, Value};

use crate::config::DependencySpec;
use crate::config::dependency_name_ok;
use crate::errors::{
    ERR_DEPENDENCY_MANIFEST_INVALID, ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE,
    ERR_DEPENDENCY_NODE_COLLISION, ERR_DEPENDENCY_PACKAGE_NOT_OWNED, ERR_DEPENDENCY_SNAPSHOT_STALE,
    MetaError,
};
use crate::manifest::METAMODEL_VERSION;
use crate::node::PACKAGE_SEP;
use crate::sha256::sha256_hex;
use crate::source::ErrorSource;
use crate::sources::DEFAULT_METAOBJECTS_DIR;

/// The directory under `.metaobjects/` holding one snapshot directory per dependency.
pub const DEPS_DIR: &str = "deps";
/// The lock `meta deps sync` writes, under `.metaobjects/`.
pub const LOCK_FILE: &str = "deps.lock.json";
/// The suffix of a dependency's canonical-JSON artifact.
pub const ARTIFACT_SUFFIX: &str = ".metaobjects.json";
/// The publisher's manifest, beside its artifact.
pub const MANIFEST_FILE: &str = "metaobjects.pkg.json";
/// A dependency artifact loads under the id `dep:<name>/<artifact>`.
pub const DEPENDENCY_SOURCE_ID_PREFIX: &str = "dep:";
/// The prefix of an `integrity` value: `sha256-` and 64 lowercase hex digits.
pub const INTEGRITY_PREFIX: &str = "sha256-";

const MANIFEST_KEYS: &[&str] = &[
    "schema_version",
    "name",
    "version",
    "metamodelVersion",
    "artifact",
    "integrity",
    "packages",
    "nodes",
];
const LOCK_KEYS: &[&str] = &["schema_version", "dependencies"];
const LOCK_ENTRY_KEYS: &[&str] = &[
    "version",
    "metamodelVersion",
    "artifact",
    "integrity",
    "packages",
    "nodes",
    "resolvedFrom",
];
/// The transports a lock entry's `resolvedFrom` may name, exactly one of them.
const RESOLVED_FROM_TRANSPORTS: &[&str] = &["path", "npm", "python", "maven", "nuget"];
const TRANSPORT_PATH: &str = "path";
const TRANSPORTS_WITH_VERSION: &[&str] = &["maven", "nuget"];
const RESOLVED_FROM_DIR: &str = "dir";
const RESOLVED_FROM_VERSION: &str = "version";

/// One entry of a validated lock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LockEntry {
    pub version: String,
    pub metamodel_version: String,
    pub artifact: String,
    pub integrity: String,
    pub packages: Vec<String>,
    pub nodes: Vec<String>,
}

/// A validated `.metaobjects/deps.lock.json`, keyed by dependency name.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Lock {
    pub dependencies: BTreeMap<String, LockEntry>,
}

/// A dependency whose snapshot was verified against the lock: the artifact the collection
/// loads first, and what it exports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedDependency {
    pub name: String,
    pub version: String,
    pub packages: Vec<String>,
    pub nodes: Vec<String>,
    pub artifact_path: PathBuf,
    /// The loader id: `dep:<name>/<artifact>`.
    pub source_id: String,
}

fn stale(detail: impl std::fmt::Display) -> MetaError {
    MetaError::code(
        ERR_DEPENDENCY_SNAPSHOT_STALE,
        format!("{detail}; run `meta deps sync`"),
    )
}

/// `sha256-` and the lowercase hex SHA-256 of `data`.
pub fn sha256_integrity(data: &[u8]) -> String {
    format!("{INTEGRITY_PREFIX}{}", sha256_hex(data))
}

/// `dep:<name>/<artifact>`.
pub fn dependency_source_id(name: &str, artifact: &str) -> String {
    format!("{DEPENDENCY_SOURCE_ID_PREFIX}{name}/{artifact}")
}

/// The package part of a resolution key (`acme::common::Customer` is `acme::common`), or
/// `""` for a bare name. A dotted tail is part of the last segment.
pub fn package_of_resolution_key(key: &str) -> &str {
    key.rfind(PACKAGE_SEP).map_or("", |i| &key[..i])
}

/// Does some pattern NAME `pkg`? Drop the pattern's last segment (it names a node); what
/// remains must be wildcard-free and equal to `pkg`. So `acme::common::**` and
/// `acme::common::Address` name `acme::common`, while `acme::**` and `**` reach its nodes
/// and name nothing. A pattern that matches a package's nodes is a weaker statement than
/// one that names the package.
pub fn explicitly_includes(patterns: Option<&[String]>, pkg: &str) -> bool {
    if pkg.is_empty() {
        return false;
    }
    patterns.unwrap_or_default().iter().any(|p| {
        let named = package_of_resolution_key(p);
        !named.is_empty() && !named.contains('*') && named == pkg
    })
}

fn is_metamodel_version(v: &str) -> bool {
    let mut parts = v.split('.');
    let digits =
        |s: Option<&str>| s.is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()));
    digits(parts.next()) && digits(parts.next()) && parts.next().is_none()
}

fn is_integrity(v: &str) -> bool {
    v.strip_prefix(INTEGRITY_PREFIX).is_some_and(|hex| {
        hex.len() == 64
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

fn unknown_keys(obj: &Map<String, Value>, allowed: &[&str]) -> Vec<String> {
    let mut extra: Vec<String> = obj
        .keys()
        .filter(|k| !allowed.contains(&k.as_str()))
        .cloned()
        .collect();
    extra.sort();
    extra
}

fn strictly_sorted(values: &[String]) -> bool {
    values.windows(2).all(|w| w[0] < w[1])
}

fn sorted_strings(
    obj: &Map<String, Value>,
    field: &str,
    fail: &dyn Fn(String) -> MetaError,
) -> Result<Vec<String>, MetaError> {
    let values: Option<Vec<String>> = obj.get(field).and_then(Value::as_array).and_then(|a| {
        a.iter()
            .map(|v| v.as_str().filter(|s| !s.is_empty()).map(str::to_string))
            .collect()
    });
    let Some(values) = values else {
        return Err(fail(format!(
            "'{field}' must be an array of non-empty strings"
        )));
    };
    if !strictly_sorted(&values) {
        return Err(fail(format!("'{field}' must be sorted")));
    }
    Ok(values)
}

fn non_empty_string<'a>(obj: &'a Map<String, Value>, field: &str) -> Option<&'a str> {
    obj.get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
}

/// Validate the fields a publisher's manifest and a lock entry share: `version`,
/// `metamodelVersion`, `artifact`, `integrity`, `packages`, `nodes`. `fail` makes the error
/// (each caller's code and context).
pub fn validate_common_fields(
    obj: &Map<String, Value>,
    fail: &dyn Fn(String) -> MetaError,
) -> Result<LockEntry, MetaError> {
    let version = obj
        .get("version")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| fail("'version' must be a non-empty string".into()))?;
    let metamodel_version = obj
        .get("metamodelVersion")
        .and_then(Value::as_str)
        .filter(|s| is_metamodel_version(s))
        .ok_or_else(|| fail("'metamodelVersion' must match ^\\d+\\.\\d+$".into()))?;
    let artifact = obj
        .get("artifact")
        .and_then(Value::as_str)
        .filter(|s| s.ends_with(ARTIFACT_SUFFIX))
        .ok_or_else(|| fail(format!("'artifact' must end with '{ARTIFACT_SUFFIX}'")))?;
    let integrity = obj
        .get("integrity")
        .and_then(Value::as_str)
        .filter(|s| is_integrity(s))
        .ok_or_else(|| fail("'integrity' must match ^sha256-[0-9a-f]{64}$".into()))?;
    Ok(LockEntry {
        version: version.to_string(),
        metamodel_version: metamodel_version.to_string(),
        artifact: artifact.to_string(),
        integrity: integrity.to_string(),
        packages: sorted_strings(obj, "packages", fail)?,
        nodes: sorted_strings(obj, "nodes", fail)?,
    })
}

/// A lock entry's `resolvedFrom`: exactly one transport, `dir` only beside a package
/// transport, and a `version` required beside `maven` and `nuget`.
fn validate_resolved_from(
    v: Option<&Value>,
    fail: &dyn Fn(String) -> MetaError,
) -> Result<(), MetaError> {
    let Some(obj) = v.and_then(Value::as_object) else {
        return Err(fail("'resolvedFrom' must be an object".into()));
    };
    let transports: Vec<&str> = RESOLVED_FROM_TRANSPORTS
        .iter()
        .copied()
        .filter(|t| obj.contains_key(*t))
        .collect();
    let [transport] = transports[..] else {
        return Err(fail(
            "'resolvedFrom' must have exactly one of 'path' / 'npm' / 'python' / 'maven' / 'nuget'"
                .into(),
        ));
    };
    if non_empty_string(obj, transport).is_none() {
        return Err(fail(format!(
            "'resolvedFrom.{transport}' must be a non-empty string"
        )));
    }
    let mut allowed = vec![transport];
    if transport != TRANSPORT_PATH {
        allowed.push(RESOLVED_FROM_DIR);
    }
    let versioned = TRANSPORTS_WITH_VERSION.contains(&transport);
    if versioned {
        allowed.push(RESOLVED_FROM_VERSION);
    }
    let extra = unknown_keys(obj, &allowed);
    if !extra.is_empty() {
        return Err(fail(format!("'resolvedFrom' unknown key(s): {extra:?}")));
    }
    if versioned && non_empty_string(obj, RESOLVED_FROM_VERSION).is_none() {
        return Err(fail(format!(
            "'resolvedFrom.version' is required beside '{transport}' and must be a non-empty string"
        )));
    }
    if obj.contains_key(RESOLVED_FROM_DIR) && non_empty_string(obj, RESOLVED_FROM_DIR).is_none() {
        return Err(fail("'resolvedFrom.dir' must be a non-empty string".into()));
    }
    Ok(())
}

/// A validated publisher manifest (`metaobjects.pkg.json`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Manifest {
    pub name: String,
    /// The fields a manifest shares with a lock entry.
    pub entry: LockEntry,
}

/// Validate a parsed `metaobjects.pkg.json`. Every shape violation (an unknown key, a
/// resurrected `mode` among them, an unsorted `packages` / `nodes`, a malformed field) is
/// `ERR_DEPENDENCY_MANIFEST_INVALID`.
pub fn validate_manifest(v: &Value) -> Result<Manifest, MetaError> {
    let fail = |m: String| {
        MetaError::code(
            ERR_DEPENDENCY_MANIFEST_INVALID,
            format!("{MANIFEST_FILE}: {m}"),
        )
    };
    let Some(obj) = v.as_object() else {
        return Err(fail("must be an object".into()));
    };
    let extra = unknown_keys(obj, MANIFEST_KEYS);
    if !extra.is_empty() {
        return Err(fail(format!("unknown key(s): {extra:?}")));
    }
    if obj.get("schema_version").and_then(Value::as_u64) != Some(1) {
        return Err(fail("'schema_version' must be 1".into()));
    }
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .filter(|n| dependency_name_ok(n))
        .ok_or_else(|| fail("'name' must match ^[a-z0-9][a-z0-9._-]*$".into()))?;
    Ok(Manifest {
        name: name.to_string(),
        entry: validate_common_fields(obj, &fail)?,
    })
}

/// Validate a parsed `.metaobjects/deps.lock.json`. Every shape violation (an unknown key,
/// unsorted dependency names, a malformed entry) is `ERR_DEPENDENCY_SNAPSHOT_STALE`.
pub fn validate_lock(v: &Value) -> Result<Lock, MetaError> {
    let lock_fail = |m: String| stale(format!("{LOCK_FILE}: {m}"));
    let Some(obj) = v.as_object() else {
        return Err(lock_fail("must be an object".into()));
    };
    let extra = unknown_keys(obj, LOCK_KEYS);
    if !extra.is_empty() {
        return Err(lock_fail(format!("unknown key(s): {extra:?}")));
    }
    if obj.get("schema_version").and_then(Value::as_u64) != Some(1) {
        return Err(lock_fail("'schema_version' must be 1".into()));
    }
    let Some(deps) = obj.get("dependencies").and_then(Value::as_object) else {
        return Err(lock_fail("'dependencies' must be an object".into()));
    };
    let names: Vec<String> = deps.keys().cloned().collect();
    if !strictly_sorted(&names) {
        return Err(lock_fail("dependency keys must be sorted".into()));
    }
    let mut dependencies = BTreeMap::new();
    for (name, entry) in deps {
        let fail = |m: String| stale(format!("{LOCK_FILE} ({name}): {m}"));
        let Some(entry) = entry.as_object() else {
            return Err(fail("must be an object".into()));
        };
        let extra = unknown_keys(entry, LOCK_ENTRY_KEYS);
        if !extra.is_empty() {
            return Err(fail(format!("unknown key(s): {extra:?}")));
        }
        let validated = validate_common_fields(entry, &fail)?;
        validate_resolved_from(entry.get("resolvedFrom"), &fail)?;
        dependencies.insert(name.clone(), validated);
    }
    Ok(Lock { dependencies })
}

/// Read `.metaobjects/deps.lock.json` under `config_dir`. `None` when there is no lock
/// (a project that declares no dependencies has none); a lock that is not JSON or fails
/// validation is `ERR_DEPENDENCY_SNAPSHOT_STALE`.
pub fn read_lock(config_dir: &Path) -> Result<Option<Lock>, MetaError> {
    let path = config_dir.join(DEFAULT_METAOBJECTS_DIR).join(LOCK_FILE);
    if !path.is_file() {
        return Ok(None);
    }
    let parsed = std::fs::read_to_string(&path)
        .map_err(|e| e.to_string())
        .and_then(|text| serde_json::from_str::<Value>(&text).map_err(|e| e.to_string()));
    match parsed {
        Ok(v) => validate_lock(&v).map(Some),
        Err(e) => Err(stale(format!(
            "{} exists but could not be read as JSON: {e}",
            path.display()
        ))),
    }
}

/// The major half of a `major.minor` metamodel version: the metadata contract is promised
/// on the major alone (ADR-0035 Amendment 2).
fn metamodel_major(v: &str) -> &str {
    v.split('.').next().unwrap_or(v)
}

/// Verify the committed snapshot against the lock, and resolve the dependencies the
/// collection loads first, in dependency NAME order (never the config's order, which must
/// not decide what the loader sees first).
///
/// Staleness (no lock, a lock entry with no config entry or the reverse, a missing
/// snapshot, a snapshot that does not hash to the lock) is `ERR_DEPENDENCY_SNAPSHOT_STALE`.
/// A dependency published against another metamodel major is
/// `ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE`, and two dependencies exporting one node are
/// `ERR_DEPENDENCY_NODE_COLLISION`. No dependencies and no lock resolve to nothing without
/// touching the disk.
pub fn verify_snapshot(
    config_dir: &Path,
    specs: &[DependencySpec],
    lock: Option<&Lock>,
) -> Result<Vec<ResolvedDependency>, MetaError> {
    let declared: BTreeSet<&str> = specs.iter().map(|d| d.name.as_str()).collect();
    let Some(lock) = lock else {
        if declared.is_empty() {
            return Ok(Vec::new());
        }
        let names: Vec<&str> = specs.iter().map(|d| d.name.as_str()).collect();
        return Err(stale(format!(
            "{} dependenc{} declared ({}) but there is no {DEFAULT_METAOBJECTS_DIR}/{LOCK_FILE}",
            names.len(),
            if names.len() == 1 { "y is" } else { "ies are" },
            names.join(", ")
        )));
    };
    if let Some(name) = lock
        .dependencies
        .keys()
        .find(|n| !declared.contains(n.as_str()))
    {
        return Err(stale(format!(
            "{DEFAULT_METAOBJECTS_DIR}/{LOCK_FILE} locks dependency \"{name}\", which {DEFAULT_METAOBJECTS_DIR}/config.json no longer declares"
        )));
    }
    let mut resolved = Vec::new();
    for name in declared {
        let Some(entry) = lock.dependencies.get(name) else {
            return Err(stale(format!(
                "dependency \"{name}\" is declared but {DEFAULT_METAOBJECTS_DIR}/{LOCK_FILE} has no entry for it"
            )));
        };
        let artifact_path = config_dir
            .join(DEFAULT_METAOBJECTS_DIR)
            .join(DEPS_DIR)
            .join(name)
            .join(&entry.artifact);
        let Ok(data) = std::fs::read(&artifact_path) else {
            return Err(stale(format!(
                "the committed snapshot for \"{name}\" is missing (expected {})",
                artifact_path.display()
            )));
        };
        let actual = sha256_integrity(&data);
        if actual != entry.integrity {
            return Err(stale(format!(
                "the committed snapshot for \"{name}\" does not match the lock — {} hashes to {actual}, the lock records {}",
                artifact_path.display(),
                entry.integrity
            )));
        }
        if metamodel_major(&entry.metamodel_version) != metamodel_major(METAMODEL_VERSION) {
            return Err(MetaError::code(
                ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE,
                format!(
                    "dependency \"{name}\" was published against metamodel {}; this toolchain speaks {METAMODEL_VERSION}. A different metamodel MAJOR is a different metadata contract — upgrade the toolchain, or use a release of \"{name}\" built against it.",
                    entry.metamodel_version
                ),
            ));
        }
        resolved.push(ResolvedDependency {
            name: name.to_string(),
            version: entry.version.clone(),
            packages: entry.packages.clone(),
            nodes: entry.nodes.clone(),
            artifact_path,
            source_id: dependency_source_id(name, &entry.artifact),
        });
    }
    // Checked across the whole set, so the error names the two in name order.
    let mut owner: BTreeMap<&str, &str> = BTreeMap::new();
    for dep in &resolved {
        for node in &dep.nodes {
            if let Some(prior) = owner.insert(node, &dep.name) {
                return Err(MetaError::code(
                    ERR_DEPENDENCY_NODE_COLLISION,
                    format!(
                        "dependencies \"{prior}\" and \"{}\" both export \"{node}\" — one fully-qualified node cannot come from two places, and whichever loaded second would silently win",
                        dep.name
                    ),
                ));
            }
        }
    }
    Ok(resolved)
}

/// Refuse any unmarked local top-level declaration in a package a dependency owns
/// before merge (`ERR_DEPENDENCY_PACKAGE_NOT_OWNED`). Only `overlay: true` is allowed.
pub fn refuse_unowned_packages(
    sources: &[(String, String)],
    dependencies: &[ResolvedDependency],
) -> Result<(), MetaError> {
    let mut owners: BTreeMap<&str, &str> = BTreeMap::new();
    for dep in dependencies {
        for pkg in &dep.packages {
            owners.entry(pkg.as_str()).or_insert(dep.name.as_str());
        }
    }
    if owners.is_empty() {
        return Ok(());
    }
    for (id, raw) in sources {
        if id.starts_with(DEPENDENCY_SOURCE_ID_PREFIX) || id.starts_with("library:") {
            continue;
        }
        let is_yaml = Path::new(id)
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("yaml") || e.eq_ignore_ascii_case("yml"));
        let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
        let doc = if is_yaml {
            saphyr::MarkedYaml::load_from_str(text)
                .ok()
                .and_then(|d| d.first().map(crate::yaml::to_value))
        } else {
            serde_json::from_str::<Value>(text).ok()
        };
        let Some(root) = doc
            .as_ref()
            .and_then(|v| v.get("metadata.root").or_else(|| v.get("metadata")))
        else {
            continue;
        };
        let root_pkg = root.get("package").and_then(Value::as_str).unwrap_or("");
        let Some(children) = root.get("children").and_then(Value::as_array) else {
            continue;
        };
        for body in children
            .iter()
            .filter_map(Value::as_object)
            .flat_map(|w| w.values())
        {
            let (name, pkg, overlay) = match body {
                Value::Object(m) => {
                    let Some(n) = m.get("name").and_then(Value::as_str) else {
                        continue;
                    };
                    let own = m.get("package").and_then(Value::as_str).unwrap_or("");
                    let p = if own.is_empty() {
                        root_pkg.to_string()
                    } else if !root_pkg.trim().is_empty() && own.starts_with(PACKAGE_SEP) {
                        format!("{root_pkg}{own}")
                    } else {
                        own.to_string()
                    };
                    (n, p, m.get("overlay") == Some(&Value::Bool(true)))
                }
                Value::String(n) => (n.as_str(), root_pkg.to_string(), false),
                _ => continue,
            };
            if name.is_empty() || overlay {
                continue;
            }
            let Some(&dep) = owners.get(pkg.as_str()) else {
                continue;
            };
            let fqn = if pkg.is_empty() {
                name.to_string()
            } else {
                format!("{pkg}{PACKAGE_SEP}{name}")
            };
            let file = Path::new(id)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(id);
            let env = if is_yaml {
                ErrorSource::yaml(id, "$", None)
            } else {
                ErrorSource::json(id, "$")
            };
            return Err(MetaError::at(
                ERR_DEPENDENCY_PACKAGE_NOT_OWNED,
                format!(
                    "\"{fqn}\" is declared in \"{file}\", but package \"{pkg}\" belongs to dependency \"{dep}\". Delete the local declaration (or move it to a package you own), or mark it with overlay: true to amend the dependency's node."
                ),
                env,
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pattern_names_a_package_only_without_a_wildcard() {
        let p = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(explicitly_includes(
            Some(&p(&["acme::common::**"])),
            "acme::common"
        ));
        assert!(explicitly_includes(
            Some(&p(&["acme::common::Address"])),
            "acme::common"
        ));
        assert!(!explicitly_includes(
            Some(&p(&["acme::**"])),
            "acme::common"
        ));
        assert!(!explicitly_includes(Some(&p(&["**"])), "acme::common"));
        assert!(!explicitly_includes(Some(&p(&["acme::*::X"])), "acme::*"));
        assert!(!explicitly_includes(None, "acme::common"));
        assert!(!explicitly_includes(Some(&p(&["Address"])), ""));
    }

    #[test]
    fn the_package_of_a_key_drops_its_last_segment() {
        assert_eq!(
            package_of_resolution_key("acme::common::Customer"),
            "acme::common"
        );
        assert_eq!(package_of_resolution_key("acme::Customers.Email"), "acme");
        assert_eq!(package_of_resolution_key("Customer"), "");
    }

    #[test]
    fn a_lock_is_validated_strictly() {
        let entry = serde_json::json!({
            "version": "1.0.0", "metamodelVersion": "1.0",
            "resolvedFrom": { "path": "../x" }, "artifact": "x.metaobjects.json",
            "integrity": format!("sha256-{}", "0".repeat(64)),
            "packages": ["a"], "nodes": ["a::A", "a::B"]
        });
        let ok = serde_json::json!({ "schema_version": 1, "dependencies": { "x": entry } });
        assert_eq!(validate_lock(&ok).unwrap().dependencies.len(), 1);
        let bad = |mutate: &dyn Fn(&mut Value)| {
            let mut v = ok.clone();
            mutate(&mut v);
            validate_lock(&v).unwrap_err().code
        };
        let stale = ERR_DEPENDENCY_SNAPSHOT_STALE;
        assert_eq!(bad(&|v| v["dependencies"]["x"]["mode"] = "x".into()), stale);
        assert_eq!(
            bad(&|v| v["dependencies"]["x"]["nodes"] = serde_json::json!(["a::B", "a::A"])),
            stale
        );
        assert_eq!(
            bad(&|v| v["dependencies"]["x"]["integrity"] = "sha256-AB".into()),
            stale
        );
        assert_eq!(
            bad(&|v| v["dependencies"]["x"]["metamodelVersion"] = "1".into()),
            stale
        );
        assert_eq!(
            bad(&|v| v["dependencies"]["x"]["resolvedFrom"]["npm"] = "y".into()),
            stale
        );
        assert_eq!(
            bad(&|v| v["dependencies"]["x"]["resolvedFrom"]["dir"] = "y".into()),
            stale
        );
        assert_eq!(bad(&|v| v["schema_version"] = 2.into()), stale);
        assert_eq!(bad(&|v| v["extra"] = 1.into()), stale);
    }
}
