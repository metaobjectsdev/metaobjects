//! ADR-0066: the business-rules vocabulary is inert in the Rust generators.
//!
//! `api.operational`, `operation.*`, `binding.rest` and `transition.action` are registered
//! and validated at load. The flat generators generate nothing from them: a model that uses
//! them emits exactly what the same model without them emits, byte for byte. The generators of
//! the rules layers (ADR-0067) are the exception, because reading this vocabulary is their job:
//! the names and contract-types layers write nothing for the model without it, and only files
//! of their own for the model with it, so they add files and move none. The data-access layer
//! (`repository`) writes for every stored entity either way; the vocabulary adds to it only the
//! guarded update of each lifecycle, at the end of that entity's file. The service layer
//! (`service`) is the enforcing shell, so it also changes files it writes either way: the
//! package's manifest and library (its dependencies and traits) and the lifecycle entity's file (its commands and state
//! checks), and it adds the declared operations' file; every other file changes only in its
//! `impl` header, which gains the policy and bodies type parameters. The transport
//! (`service-routes`) mounts what the service holds, so it changes only its manifest and its
//! router, which gain the commands' and declared operations' routes.
//!
//! The model pair is `fixtures/codegen-noop/rules/{with,without}`, shared with the other
//! ports (the table in that directory's README lists each port's test).

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::collections::BTreeMap;
use std::path::Path;

use common::Scratch;
use metaobjects_codegen::generator::GenContext;
use metaobjects_codegen::project::load_project;
use metaobjects_codegen::shipped_generators;

const MODEL_FILE: &str = "meta.purchasing.json";

/// The generators of the rules layers (ADR-0067) that read nothing but this vocabulary, named
/// so a flat generator can never be excused by accident.
const LAYER_GENERATORS: &[&str] = &["rules-names", "contract-types"];

/// The data-access layer (ADR-0067 layer 3): it holds the guarded update of each lifecycle.
const DATA_ACCESS: &[&str] = &["repository"];

/// The service layer (ADR-0067 layer 4): the enforcing shell, which acts on the vocabulary.
const SERVICE: &[&str] = &["service"];

/// The transport (ADR-0067 layer 5): it mounts the service's operations as routes.
const TRANSPORT: &[&str] = &["service-routes"];

/// The security tests (ADR-0066 Amendment 1): they emit HTTP checks for declared operations and
/// derived lifecycle commands as well as derived CRUD routes.
const SECURITY_TESTS: &[&str] = &["security-tests"];

/// Which shipped generators a call runs.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Pick {
    Flat,
    Layers,
    DataAccess,
    Service,
    Transport,
    SecurityTests,
    /// The model explorer: it documents every node, so it is meant to show the rules.
    Docs,
}

fn pick_of(name: &str) -> Pick {
    if LAYER_GENERATORS.contains(&name) {
        Pick::Layers
    } else if DATA_ACCESS.contains(&name) {
        Pick::DataAccess
    } else if SERVICE.contains(&name) {
        Pick::Service
    } else if TRANSPORT.contains(&name) {
        Pick::Transport
    } else if SECURITY_TESTS.contains(&name) {
        Pick::SecurityTests
    } else if name == "docs-site" {
        Pick::Docs
    } else {
        Pick::Flat
    }
}

/// Every file the picked shipped generators write for one variant: path to contents.
fn emit(variant: &str, pick: Pick) -> BTreeMap<String, String> {
    emit_where(variant, |name| pick_of(name) == pick)
}

/// Every file the shipped generators `keep` selects write for one variant: path to contents.
fn emit_where(variant: &str, keep: impl Fn(&str) -> bool) -> BTreeMap<String, String> {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/codegen-noop/rules")
        .join(variant)
        .join(MODEL_FILE);
    let model =
        std::fs::read_to_string(&fixture).unwrap_or_else(|e| panic!("{}: {e}", fixture.display()));
    // One project name for both variants, so nothing that stamps it into output can differ.
    let project = Scratch::project(
        "rules-inert",
        &[(&format!("metaobjects/{MODEL_FILE}"), &model)],
    );
    let loaded = load_project(project.path(), None, false).expect("the model loads clean");
    let ctx = GenContext {
        tree: &loaded.result.tree,
        root: loaded.result.root,
        entities: &[],
        collection: &loaded.collection,
        reference_nodes: &loaded.reference_nodes,
        generated_files: None,
        provided_packages: None,
        registry: &loaded.registry,
    };
    let mut files = BTreeMap::new();
    for g in shipped_generators()
        .into_iter()
        .filter(|g| g.name() != "shared-model")
    {
        if !keep(g.name()) {
            continue;
        }
        let emitted = g
            .generate(&ctx)
            .unwrap_or_else(|e| panic!("the {} generator runs: {e:?}", g.name()));
        for f in emitted {
            // Two generators that both write a shared crate write the same bytes.
            if let Some(prev) = files.insert(f.path.clone(), f.content.clone()) {
                assert_eq!(prev, f.content, "{} is written twice, differently", f.path);
            }
        }
    }
    files
}

#[test]
fn a_model_with_operations_and_transitions_generates_what_it_does_without_them() {
    let with = emit("with", Pick::Flat);
    let without = emit("without", Pick::Flat);
    assert!(!without.is_empty(), "the model generates something");
    assert_eq!(
        with.keys().collect::<Vec<_>>(),
        without.keys().collect::<Vec<_>>()
    );
    for (path, text) in &without {
        assert_eq!(&with[path], text, "{path}");
    }
    proof::prove_together("codegen-noop/rules", 7);
}

#[test]
fn the_model_explorer_documents_operations_and_transitions() {
    let with = emit("with", Pick::Docs);
    let without = emit("without", Pick::Docs);
    let view = "site/explorer.json";
    assert!(with.contains_key(view) && without.contains_key(view));
    assert_ne!(
        with[view], without[view],
        "the explorer lists the rules nodes"
    );
    proof::prove_together("codegen-noop/rules", 7);
}

#[test]
fn the_rules_layer_generators_write_nothing_without_the_vocabulary_and_only_their_own_files_with_it()
 {
    assert!(emit("without", Pick::Layers).is_empty());
    let layers = emit("with", Pick::Layers);
    assert!(
        !layers.is_empty(),
        "the rules layers generate from the model"
    );
    let flat = emit("with", Pick::Flat);
    for path in layers.keys() {
        assert!(
            !flat.contains_key(path),
            "{path} is also a flat generator's file"
        );
    }
    proof::prove_together("codegen-noop/rules", 7);
}

#[test]
fn the_data_access_layer_writes_the_same_files_and_adds_only_the_guarded_updates_with_the_vocabulary()
 {
    let with = emit("with", Pick::DataAccess);
    let without = emit("without", Pick::DataAccess);
    assert!(!without.is_empty(), "the stored entity has a store");
    assert_eq!(
        with.keys().collect::<Vec<_>>(),
        without.keys().collect::<Vec<_>>()
    );
    let flat = emit("with", Pick::Flat);
    // The lifecycle is `PurchaseRequest.status` (see the README of the model pair).
    let lifecycle_entity = "acme_purchasing_store/src/purchase_request.rs";
    for (path, text) in &without {
        assert!(
            !flat.contains_key(path),
            "{path} is also a flat generator's file"
        );
        if path != lifecycle_entity {
            assert_eq!(&with[path], text, "{path}");
            continue;
        }
        let added = with[path]
            .strip_prefix(text.as_str())
            .unwrap_or_else(|| panic!("{path} changes, not only grows, with the vocabulary"));
        assert!(
            added.starts_with("\n/// The guarded update of the lifecycle `status`")
                && added.contains("pub async fn transition_status<"),
            "{path} gains more than the guarded update:\n{added}"
        );
    }
    proof::prove_together("codegen-noop/rules", 7);
}

#[test]
fn the_service_layer_adds_the_operations_and_changes_only_the_library_and_the_lifecycle_entity() {
    let with = emit("with", Pick::Service);
    let without = emit("without", Pick::Service);
    assert!(!without.is_empty(), "the stored entity has a service");
    let flat = emit("with", Pick::Flat);
    let added: Vec<&String> = with.keys().filter(|p| !without.contains_key(*p)).collect();
    assert_eq!(added, ["acme_purchasing_service/src/operations.rs"]);
    // The manifest gains the rules and contract crates the shell names.
    let changes = [
        "acme_purchasing_service/Cargo.toml",
        "acme_purchasing_service/src/lib.rs",
        "acme_purchasing_service/src/purchase_request.rs",
    ];
    for (path, text) in &without {
        assert!(
            !flat.contains_key(path),
            "{path} is also a flat generator's file"
        );
        if changes.contains(&path.as_str()) {
            assert_ne!(&with[path], text, "{path} acts on the vocabulary");
        } else {
            // Any other file changes only in its `impl` header, which gains the policy and the
            // bodies the declared rules are run with.
            let header = with[path]
                .replace(
                    "    P: crate::PurchasingPolicy<A, D::Conn>,\n    B: crate::PurchasingBodies<A, D::Conn>,\n",
                    "",
                )
                .replace("<D, A, P, B, H, E>", "<D, A, H, E>");
            assert_eq!(&header, text, "{path}");
        }
    }
    proof::prove_together("codegen-noop/rules", 7);
}

#[test]
fn the_transport_writes_the_same_files_and_changes_only_its_manifest_and_router() {
    let with = emit("with", Pick::Transport);
    let without = emit("without", Pick::Transport);
    assert!(!without.is_empty(), "the stored entity has routes");
    assert_eq!(
        with.keys().collect::<Vec<_>>(),
        without.keys().collect::<Vec<_>>()
    );
    let flat = emit("with", Pick::Flat);
    // The manifest gains the contract crate the operations' inputs come from.
    let changes = [
        "acme_purchasing_http/Cargo.toml",
        "acme_purchasing_http/src/lib.rs",
    ];
    for (path, text) in &without {
        assert!(
            !flat.contains_key(path),
            "{path} is also a flat generator's file"
        );
        if changes.contains(&path.as_str()) {
            assert_ne!(&with[path], text, "{path} acts on the vocabulary");
        } else {
            assert_eq!(&with[path], text, "{path}");
        }
    }
    proof::prove_together("codegen-noop/rules", 7);
}

/// 1.4.0: `api.eventing` and `api.batch` (with `operation.event`, `.export` and `.import`, and
/// `binding.messaging` and `binding.file`) are registered and nothing is generated from them.
/// `with-delivery` is `with` plus one API of each kind; every generator but the model explorer
/// writes exactly what it writes for `with`, the service generators included: they read only
/// `api.operational` and select its `binding.rest` by subtype.
#[test]
fn eventing_and_batch_apis_generate_what_the_model_without_them_does() {
    let every = |name: &str| name != "docs-site";
    let with = emit_where("with", every);
    let delivery = emit_where("with-delivery", every);
    assert!(with.len() > 10, "the model generates something");
    assert_eq!(
        delivery.keys().collect::<Vec<_>>(),
        with.keys().collect::<Vec<_>>()
    );
    for (path, text) in &with {
        assert_eq!(&delivery[path], text, "{path}");
    }
    proof::prove_together("codegen-noop/rules", 7);
}
