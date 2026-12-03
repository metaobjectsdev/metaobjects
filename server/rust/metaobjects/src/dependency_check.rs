//! FR-023 phase 2, the upstream dependency check behind `cargo meta verify --deps`.
//!
//! For each declared dependency: resolve its `path`, read and validate the publisher's
//! `metaobjects.pkg.json`, hash the artifact beside it, and compare with the lock. Ported
//! from the TypeScript `checkDependencies` (`cli/src/lib/dependency-sync.ts`) and Python's
//! `config/dependency_check.py`; the `expectCheck` arm of `fixtures/dependency-conformance/`
//! pins the behaviour.
//!
//! The check is a pure function of the config, the lock and the publisher's directory. It
//! writes nothing and needs no loader: Node `meta deps sync`, the only writer of the lock
//! and the snapshot, is what repairs a drift this reports.
//!
//! Only the `path` transport is resolved here. An `npm` / `python` / `maven` / `nuget`
//! dependency is found through the consumer's installed packages or local package caches,
//! which the Node toolchain reads, so this check reports it `unresolved` and names
//! `meta deps check`: a check that cannot check must not pass.

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::config::{DependencySpec, DependencyTransport};
use crate::dependencies::{
    INTEGRITY_PREFIX, Lock, MANIFEST_FILE, Manifest, sha256_integrity, validate_manifest,
};
use crate::errors::ERR_DEPENDENCY_UPSTREAM_DRIFT;

/// One dependency's verdict.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckStatus {
    /// The artifact resolves and hashes to the lock's `integrity`.
    Current,
    /// The artifact resolves, but hashes to something else.
    Drifted,
    /// The check could not compare, so it must not pass.
    Unresolved,
}

impl CheckStatus {
    /// The corpus's word for the status.
    pub fn as_str(self) -> &'static str {
        match self {
            CheckStatus::Current => "current",
            CheckStatus::Drifted => "drifted",
            CheckStatus::Unresolved => "unresolved",
        }
    }
}

/// One declared dependency's result. `lock_*` are `None` exactly when the lock has no entry
/// for it; `installed_*` are `None` exactly when resolution itself failed; `detail` is the
/// reason, for `Unresolved` only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DependencyCheckResult {
    pub name: String,
    pub status: CheckStatus,
    pub lock_version: Option<String>,
    pub lock_integrity: Option<String>,
    pub installed_version: Option<String>,
    pub installed_integrity: Option<String>,
    pub detail: Option<String>,
}

/// The transport's key in the config, for the message about a non-path transport.
fn transport_key(t: &DependencyTransport) -> &'static str {
    match t {
        DependencyTransport::Path(_) => "path",
        DependencyTransport::Npm { .. } => "npm",
        DependencyTransport::Python { .. } => "python",
        DependencyTransport::Maven { .. } => "maven",
        DependencyTransport::Nuget { .. } => "nuget",
    }
}

fn resolve_dir(config_dir: &Path, spec: &DependencySpec) -> Result<PathBuf, String> {
    let DependencyTransport::Path(path) = &spec.transport else {
        return Err(format!(
            "the \"{}\" transport is resolved by the Node toolchain; run `meta deps check` to check this dependency",
            transport_key(&spec.transport)
        ));
    };
    let target = config_dir.join(path);
    if !target.is_dir() {
        return Err(format!(
            "the \"path\" transport resolved to {}, but no directory exists there",
            target.display()
        ));
    }
    Ok(target)
}

/// `<dir>/metaobjects.pkg.json`, strict, and the artifact bytes beside it, verified to hash
/// to the manifest's own `integrity` (a publisher who bypassed the shared-model generator
/// is caught here).
fn read_manifest(dir: &Path) -> Result<(Manifest, Vec<u8>), String> {
    let manifest_path = dir.join(MANIFEST_FILE);
    let shown = manifest_path.display();
    let raw = std::fs::read(&manifest_path)
        .map_err(|_| format!("no {MANIFEST_FILE} found at {shown}"))?;
    let parsed: Value =
        serde_json::from_slice(&raw).map_err(|e| format!("{shown} is not valid JSON: {e}"))?;
    let manifest = validate_manifest(&parsed)
        .map_err(|e| format!("{shown} failed schema validation — {}", e.message))?;

    let artifact = &manifest.entry.artifact;
    let artifact_path = dir.join(artifact);
    let data = std::fs::read(&artifact_path).map_err(|_| {
        format!(
            "the manifest names artifact \"{artifact}\", but it is missing at {}",
            artifact_path.display()
        )
    })?;
    let actual = sha256_integrity(&data);
    if actual != manifest.entry.integrity {
        return Err(format!(
            "{} hashes to {actual}, but the manifest records {}",
            artifact_path.display(),
            manifest.entry.integrity
        ));
    }
    Ok((manifest, data))
}

/// Resolve each declared dependency and compare its artifact's TRUE hash (re-hashed from
/// the bytes on disk, never the manifest's own field taken on faith) with the lock's.
/// Read-only. One result per declared dependency, in name order. `lock` is `None` when
/// there is no lock file, which makes every dependency `Unresolved`.
pub fn check_dependencies(
    config_dir: &Path,
    specs: &[DependencySpec],
    lock: Option<&Lock>,
) -> Vec<DependencyCheckResult> {
    let mut sorted: Vec<&DependencySpec> = specs.iter().collect();
    sorted.sort_by(|a, b| a.name.cmp(&b.name));
    sorted
        .into_iter()
        .map(|spec| {
            let entry = lock.and_then(|l| l.dependencies.get(&spec.name));
            let lock_version = entry.map(|e| e.version.clone());
            let lock_integrity = entry.map(|e| e.integrity.clone());
            let unresolved = |detail: String, installed: Option<(String, String)>| {
                let (installed_version, installed_integrity) = installed.unzip();
                DependencyCheckResult {
                    name: spec.name.clone(),
                    status: CheckStatus::Unresolved,
                    lock_version: lock_version.clone(),
                    lock_integrity: lock_integrity.clone(),
                    installed_version,
                    installed_integrity,
                    detail: Some(detail),
                }
            };
            let (manifest, data) =
                match resolve_dir(config_dir, spec).and_then(|d| read_manifest(&d)) {
                    Ok(read) => read,
                    Err(detail) => return unresolved(detail, None),
                };
            let installed = sha256_integrity(&data);
            let Some(entry) = entry else {
                return unresolved(
                    "declared, and resolves, but is not in the lock yet".into(),
                    Some((manifest.entry.version, installed)),
                );
            };
            DependencyCheckResult {
                name: spec.name.clone(),
                status: if installed == entry.integrity {
                    CheckStatus::Current
                } else {
                    CheckStatus::Drifted
                },
                lock_version,
                lock_integrity,
                installed_version: Some(manifest.entry.version),
                installed_integrity: Some(installed),
                detail: None,
            }
        })
        .collect()
}

/// The first 8 hex digits of an `sha256-<hex>` integrity, the report's short form.
pub fn hash8(integrity: &str) -> &str {
    let hex = integrity
        .strip_prefix(INTEGRITY_PREFIX)
        .unwrap_or(integrity);
    &hex[..hex.len().min(8)]
}

fn describe(version: Option<&str>, integrity: Option<&str>) -> String {
    format!(
        "{} ({})",
        version.unwrap_or("(none)"),
        integrity.map_or("n/a", hash8)
    )
}

/// One report line per dependency, the shape every port prints.
pub fn format_check_line(r: &DependencyCheckResult) -> String {
    let lock = describe(r.lock_version.as_deref(), r.lock_integrity.as_deref());
    match r.status {
        CheckStatus::Current => format!("{}: current — {lock}", r.name),
        CheckStatus::Drifted => format!(
            "{}: drifted — lock {lock}, installed {}; run meta deps sync and review the artifact diff",
            r.name,
            describe(
                r.installed_version.as_deref(),
                r.installed_integrity.as_deref()
            )
        ),
        CheckStatus::Unresolved => format!(
            "{}: unresolved — {}; run meta deps sync once the dependency is reachable",
            r.name,
            r.detail
                .as_deref()
                .unwrap_or("could not resolve the dependency")
        ),
    }
}

/// The failure summary, naming the one code every non-current result is reported under.
pub fn summary_line(command: &str, failing: usize, total: usize) -> String {
    let plural = if total == 1 { "y" } else { "ies" };
    format!(
        "{command}: {failing} of {total} dependenc{plural} drifted or unresolved ({ERR_DEPENDENCY_UPSTREAM_DRIFT})."
    )
}
