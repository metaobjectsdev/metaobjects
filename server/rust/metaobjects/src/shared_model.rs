//! FR-023 §4.3: the shared-model contract, publisher side. The flattened shared-model
//! artifact and the manifest that pins it, the pair a consumer's `meta deps sync` copies into
//! its own repository and verifies.
//!
//! Mirrors `build-shared-model.ts` in `codegen-ts` (and `metaobjects.shared_model`, the JVM's
//! `SharedModel` and C#'s `MetaObjects.Config.SharedModel`), and is held to it by the shared
//! `fixtures/shared-model-conformance/` corpus: the artifact and manifest bytes are the
//! contract, so a project that changes which port publishes sees no spurious `drifted`.
//!
//! Two stages, both pure of the run, and both in the core crate on purpose. The `shared-model`
//! generator, which an application may own (`cargo meta eject shared-model`), decides which
//! source files may contribute and which version is published, and calls these for everything
//! a consumer checks: what is selected, that the selection is closed, the document's bytes, the
//! hash over them, and the manifest's shape and file names. An owned copy that changed any of
//! those would publish an artifact a consumer's sync refuses, or worse, accepts and cannot
//! load, so they are not in the copy.
//!
//! [`build_shared_model`] (design §4.3 steps 1 to 5), in order:
//!
//! 1. Standalone, strict load of the files with the run's registry (the same vocabulary the
//!    project's own metadata loaded with).
//! 2. Select the top-level nodes matching the compiled include/exclude scope. Never
//!    `template.*` (a publisher's prompts are not a consumer's shapes), and never
//!    `requirement.*` unless the publisher opts in with `requirements` (default off).
//! 3. Closure check: every `extends` target and every ref-bearing attribute value of a selected
//!    node (and of its own descendants) must resolve to a selected node, else the selection is
//!    not self-contained and the build fails naming the `(referrer, target)` pairs. A selected
//!    requirement's `@implementedBy` claims are followed too: they are deliberately not loader
//!    references (a planned claim may name a node that does not exist yet), but an exported
//!    requirement claiming a node the export leaves out would dangle in every consumer that
//!    inherits it.
//! 4. Serialize the selection with [`serialize_shared_document`].
//! 5. Re-load the emitted document standalone with core providers only, strict: a consumer
//!    loads it with its own providers, and an export must not need the publisher's non-core
//!    vocabulary.
//!
//! [`render_shared_model_files`] (step 6): `<name>.metaobjects.json` and
//! `metaobjects.pkg.json`, the manifest carrying the sha256 of the artifact's bytes.

use std::collections::BTreeSet;
use std::fmt;

use serde_json::{Map, Value};

use crate::docs_view::resolve_claim_target;
use crate::errors::MetaError;
use crate::json::to_js_pretty;
use crate::loader::{Loader, REF_BEARING_ATTR_NAMES, is_ref_bearing_attr, split_child_tail};
use crate::manifest::METAMODEL_VERSION;
use crate::naming::package_of_resolution_key;
use crate::node::{NodeId, Tree};
use crate::providers::default_registry;
use crate::registry::TypeRegistry;
use crate::scope::{compile_scope, matches_scope};
use crate::serializer::serialize_shared_document;
use crate::sha256::sha256_hex;
use crate::validate::util::ObjectIndex;

/// The manifest's file name, as `meta deps sync` reads it (the same value as every port's).
pub const MANIFEST_FILE: &str = "metaobjects.pkg.json";
/// The artifact's file-name suffix: `<name>.metaobjects.json`.
pub const ARTIFACT_SUFFIX: &str = ".metaobjects.json";
/// The prefix of the manifest's `integrity`.
pub const INTEGRITY_PREFIX: &str = "sha256-";
/// Design §3.2: the manifest schema's own version, distinct from `metamodelVersion`.
pub const MANIFEST_SCHEMA_VERSION: u32 = 1;

const TYPE_REQUIREMENT: &str = "requirement";
const TYPE_TEMPLATE: &str = "template";
const ATTR_IMPLEMENTED_BY: &str = "implementedBy";
const CHILD_REF_SEP: char = '.';

/// Why a publish was refused. The reason (and, for [`Reason::NotClosed`], the pairs) is the
/// contract the conformance corpus pins; the message is not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// A publisher file did not load with the run's registry.
    LoadFailed,
    /// The input cannot be published as given: a malformed scope pattern, or a selected node
    /// with no package.
    InvalidInput,
    /// `include` / `exclude` select no node.
    EmptySelection,
    /// A selected node references a node outside the selection.
    NotClosed,
    /// The selection loads with the publisher's providers but not with core vocabulary alone.
    NonCoreVocabulary,
}

impl Reason {
    /// The corpus's spelling of the reason.
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::LoadFailed => "load-failed",
            Reason::InvalidInput => "invalid-input",
            Reason::EmptySelection => "empty-selection",
            Reason::NotClosed => "not-closed",
            Reason::NonCoreVocabulary => "non-core-vocabulary",
        }
    }
}

/// A publish the contract refuses.
#[derive(Debug, Clone)]
pub struct SharedModelError {
    pub reason: Reason,
    pub message: String,
    /// For [`Reason::NotClosed`], the exhaustive `(referrer, target)` resolution keys the
    /// selection leaves dangling, sorted by referrer then target. Empty otherwise.
    pub pairs: Vec<(String, String)>,
}

impl fmt::Display for SharedModelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for SharedModelError {}

/// What to publish: the inputs a publisher's generator decides.
#[derive(Debug, Clone, Default)]
pub struct SharedModelInput {
    /// The dependency key a consumer syncs under, and the artifact's basename.
    pub name: String,
    /// The publisher's own source files that may contribute, as `(id, text)` pairs (the
    /// loader's input; an id ending in `.yaml` or `.yml` loads as YAML).
    pub sources: Vec<(String, String)>,
    /// Scope patterns (the `acme::platform::**` grammar of `scope`) of the top-level nodes to
    /// publish.
    pub include: Vec<String>,
    /// Applied after `include`.
    pub exclude: Vec<String>,
    /// Publish the selected `requirement.*` nodes as well. `template.*` is never published.
    pub requirements: bool,
}

/// A selection that passed every check, serialized. Produced by [`build_shared_model`] and
/// consumed by [`render_shared_model_files`]; nothing else should construct or change one,
/// because `document` is exactly the bytes that were re-loaded with core vocabulary and the
/// manifest's hash is taken over them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SharedModel {
    pub name: String,
    /// The canonical-JSON `metadata.root` document: the artifact's bytes.
    pub document: String,
    /// The metadata packages the selection spans, sorted.
    pub packages: Vec<String>,
    /// The resolution key of every selected top-level node, sorted.
    pub nodes: Vec<String>,
}

/// The two files a shared model is published as, each `(path, content)`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SharedModelFiles {
    /// `<name>.metaobjects.json`.
    pub artifact: (String, String),
    /// `metaobjects.pkg.json`, carrying the artifact's sha256.
    pub manifest: (String, String),
}

/// `<name>.metaobjects.json`: the artifact's file name, as `meta deps sync` reads it.
pub fn artifact_file_name(name: &str) -> String {
    format!("{name}{ARTIFACT_SUFFIX}")
}

fn refused(reason: Reason, message: String) -> SharedModelError {
    SharedModelError {
        reason,
        message,
        pairs: Vec::new(),
    }
}

/// A node and its own descendants, the node itself first. ADR-0039 sanctioned own-only case:
/// [`serialize_shared_document`] writes each selected node's own layer only (`extends`
/// preserved, not flattened), so the closure check walks exactly what will be emitted, never
/// what `extends` would contribute (that is the base's own layer, checked when the base is
/// itself selected).
fn walk_own(tree: &Tree, id: NodeId, out: &mut Vec<NodeId>) {
    out.push(id);
    // ADR-0039: own — see the doc comment: the walk covers the emitted (declared) layer.
    for &child in tree.own_children(id) {
        walk_own(tree, child, out);
    }
}

/// The package a requirement's `@implementedBy` claims resolve in (ADR-0042): its own
/// package, else the nearest enclosing node's, stopping at the top-level node, whose file's
/// default package is the answer.
fn requirement_package(tree: &Tree, id: NodeId) -> String {
    let mut cur = id;
    loop {
        let n = tree.node(cur);
        if let Some(p) = n.package.as_deref().filter(|p| !p.is_empty()) {
            return p.to_string();
        }
        match n.parent {
            Some(parent) if tree.node(parent).parent.is_some() => cur = parent,
            _ => return n.file_default_package.clone().unwrap_or_default(),
        }
    }
}

/// Design §4.3 step 3. The tree already loaded (step 1), so every reference found here
/// resolves to some node in it: the loader refuses a dangling `extends` or object reference
/// before this runs. What is not guaranteed is that the resolved node is selected.
fn check_closure(
    tree: &Tree,
    root: NodeId,
    selected: &[NodeId],
    selected_keys: &BTreeSet<String>,
) -> Vec<(String, String)> {
    let objects = ObjectIndex::build(tree, root);
    let mut pairs: BTreeSet<(String, String)> = BTreeSet::new();
    for &top in selected {
        let referrer_key = tree.resolution_key(top);
        let mut walked = Vec::new();
        walk_own(tree, top, &mut walked);
        for node in walked {
            let referrer_pkg = tree.effective_package(node);
            let n = tree.node(node);
            let mut candidates: Vec<String> = Vec::new();
            if let Some(s) = n.super_ref.as_deref().filter(|s| !s.is_empty()) {
                candidates.push(s.to_string());
            }
            for &attr in REF_BEARING_ATTR_NAMES {
                if !is_ref_bearing_attr(&n.type_name, attr) {
                    continue;
                }
                // ADR-0039 sanctioned own-only case (as for walk_own): an inherited
                // ref-bearing attr belongs to the base's own layer and is checked when the
                // base is walked; the resolving read would attribute it to this node.
                if let Some(Value::String(s)) = tree.own_attr(node, attr).map(|a| &a.value) {
                    candidates.push(s.clone());
                }
            }
            let mut targets: Vec<NodeId> = candidates
                .iter()
                .filter_map(|raw| objects.resolve(split_child_tail(raw).0, &referrer_pkg))
                .collect();
            if n.type_name == TYPE_REQUIREMENT {
                // `@implementedBy` resolves with the requirement's own resolver, in the
                // requirement's package (ADR-0042), owner segment only: a member claim
                // (`Customer.email`) is closed when its owner is selected. A claim that
                // resolves nothing names nothing the export could carry, so it is not a pair.
                // ADR-0039 sanctioned own-only case, as for the ref-bearing attrs above.
                let claim_pkg = requirement_package(tree, node);
                if let Some(Value::Array(claims)) =
                    tree.own_attr(node, ATTR_IMPLEMENTED_BY).map(|a| &a.value)
                {
                    for claim in claims.iter().filter_map(Value::as_str) {
                        let owner = claim.split(CHILD_REF_SEP).next().unwrap_or_default();
                        if let Some(t) =
                            resolve_claim_target(tree, root, &objects, owner, &claim_pkg)
                        {
                            targets.push(t);
                        }
                    }
                }
            }
            for target in targets {
                let target_key = tree.resolution_key(target);
                if !selected_keys.contains(&target_key) {
                    pairs.insert((referrer_key.clone(), target_key));
                }
            }
        }
    }
    pairs.into_iter().collect()
}

/// Load `input.sources` standalone, select by `include` / `exclude`, and return the selection
/// as a checked, serialized shared model (design §4.3 steps 1 to 5). `registry` is the run's
/// own (the vocabulary the project loaded with); the re-load of step 5 always uses the core
/// registry alone.
pub fn build_shared_model(
    input: &SharedModelInput,
    registry: &TypeRegistry,
) -> Result<SharedModel, SharedModelError> {
    let name = &input.name;
    if input.include.is_empty() {
        // An empty `include` would select everything under the scope grammar; a publisher
        // names what it publishes.
        return Err(refused(
            Reason::InvalidInput,
            format!("sharedModel(\"{name}\"): `include` is empty; name the nodes to publish"),
        ));
    }
    // Step 1: standalone, strict load with the run's registry.
    let loaded = Loader::new(registry)
        .strict(true)
        .load_sources(&input.sources);
    if let Some(first) = loaded.errors.first() {
        return Err(refused(
            Reason::LoadFailed,
            format!("sharedModel(\"{name}\"): {first}"),
        ));
    }
    let (tree, root) = (&loaded.tree, loaded.root);

    // Step 2: select top-level nodes. ADR-0039 sanctioned own: the root never extends, so its
    // own children are its effective children.
    let scope = compile_scope(Some(&input.include), Some(&input.exclude)).map_err(|e| {
        refused(
            Reason::InvalidInput,
            format!("sharedModel(\"{name}\"): {e}"),
        )
    })?;
    let selected: Vec<NodeId> = tree
        .own_children(root)
        .iter()
        .copied()
        .filter(|&id| {
            let t = tree.node(id).type_name.as_str();
            t != TYPE_TEMPLATE
                && (input.requirements || t != TYPE_REQUIREMENT)
                && matches_scope(&tree.resolution_key(id), &scope)
        })
        .collect();
    if selected.is_empty() {
        let dropped = if input.requirements {
            "template.*"
        } else {
            "requirement.* and template.*"
        };
        return Err(refused(
            Reason::EmptySelection,
            format!(
                "sharedModel(\"{name}\"): selected no nodes (include/exclude, always excluding \
                 {dropped}); nothing to publish. Check `include`."
            ),
        ));
    }

    // Step 3: closure.
    let selected_keys: BTreeSet<String> =
        selected.iter().map(|&id| tree.resolution_key(id)).collect();
    let failures = check_closure(tree, root, &selected, &selected_keys);
    if !failures.is_empty() {
        // ADR-0039 sanctioned own, as in step 2: a template is never exported, so a reference
        // to one can only be closed by excluding the referrer.
        let template_keys: BTreeSet<String> = tree
            .own_children(root)
            .iter()
            .filter(|&&id| tree.node(id).type_name == TYPE_TEMPLATE)
            .map(|&id| tree.resolution_key(id))
            .collect();
        let lines: Vec<String> = failures
            .iter()
            .map(|(referrer, target)| {
                let fix = if template_keys.contains(target) {
                    "templates are never exported; exclude the referrer"
                } else {
                    "include it or exclude the referrer"
                };
                format!("  {referrer} -> {target}: {fix}")
            })
            .collect();
        return Err(SharedModelError {
            reason: Reason::NotClosed,
            message: format!(
                "sharedModel(\"{name}\"): the selection is not closed; these references point \
                 outside it:\n{}",
                lines.join("\n")
            ),
            pairs: failures,
        });
    }

    // Step 4: serialize (sorted by resolution key; an unpackaged node is refused).
    let document = serialize_shared_document(tree, &selected).map_err(|e| {
        refused(
            Reason::InvalidInput,
            format!("sharedModel(\"{name}\"): {e}"),
        )
    })?;

    // Step 5: re-load with core providers only, strict. A consumer loads this artifact with its
    // own providers, never the publisher's, so an export needing publisher-only vocabulary
    // must fail here, not at the consumer.
    let core = default_registry().map_err(|e| core_failure(name, &e))?;
    let reloaded = Loader::new(&core)
        .strict(true)
        .load_sources(&[(artifact_file_name(name), document.clone())]);
    if let Some(first) = reloaded.errors.first() {
        return Err(core_failure(name, first));
    }

    Ok(SharedModel {
        name: name.clone(),
        document,
        packages: selected_keys
            .iter()
            .map(|k| package_of_resolution_key(k).to_string())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect(),
        nodes: selected_keys.into_iter().collect(),
    })
}

fn core_failure(name: &str, e: &MetaError) -> SharedModelError {
    refused(
        Reason::NonCoreVocabulary,
        format!(
            "sharedModel(\"{name}\"): the export needs a provider this toolchain does not ship; \
             exports must load with core vocabulary: {}",
            e.message
        ),
    )
}

/// The artifact and the manifest that pins it (design §4.3 step 6, §3.2), as the two files a
/// consumer's `meta deps sync` reads: the manifest names the artifact and carries the sha256
/// of its bytes, so the pair is rendered together and never one without the other.
pub fn render_shared_model_files(model: &SharedModel, version: &str) -> SharedModelFiles {
    let artifact_path = artifact_file_name(&model.name);
    let integrity = format!(
        "{INTEGRITY_PREFIX}{}",
        sha256_hex(model.document.as_bytes())
    );
    let strings =
        |items: &[String]| Value::Array(items.iter().cloned().map(Value::String).collect());
    let mut manifest = Map::new();
    manifest.insert(
        "schema_version".into(),
        Value::from(MANIFEST_SCHEMA_VERSION),
    );
    manifest.insert("name".into(), Value::String(model.name.clone()));
    manifest.insert("version".into(), Value::String(version.to_string()));
    manifest.insert(
        "metamodelVersion".into(),
        Value::String(METAMODEL_VERSION.to_string()),
    );
    manifest.insert("artifact".into(), Value::String(artifact_path.clone()));
    manifest.insert("integrity".into(), Value::String(integrity));
    manifest.insert("packages".into(), strings(&model.packages));
    manifest.insert("nodes".into(), strings(&model.nodes));
    let mut manifest_text = to_js_pretty(&Value::Object(manifest));
    manifest_text.push('\n');
    SharedModelFiles {
        artifact: (artifact_path, model.document.clone()),
        manifest: (MANIFEST_FILE.to_string(), manifest_text),
    }
}
