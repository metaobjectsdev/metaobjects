//! The shared-model publisher against the shared `fixtures/shared-model-conformance/` corpus:
//! every case publishes exactly the pinned artifact and manifest bytes, or is refused for the
//! pinned reason (and, for `not-closed`, exactly the pinned `(referrer, target)` pairs), as in
//! every other port. The engine is `metaobjects::shared_model`, the one the `shared-model`
//! generator calls.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::{Path, PathBuf};

use metaobjects::errors::MetaError;
use metaobjects::manifest::METAMODEL_VERSION;
use metaobjects::providers::{Provider, compose_registry, core_providers, default_registry};
use metaobjects::registry::{AttrSchema, TypeRegistry};
use metaobjects::shared_model::{
    MANIFEST_FILE, SharedModelInput, artifact_file_name, build_shared_model,
    render_shared_model_files,
};
use serde_json::Value;

/// The token the manifest goldens carry where the toolchain's `metamodelVersion` goes.
const METAMODEL_VERSION_TOKEN: &str = "@@METAMODEL_VERSION@@";

fn corpus_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/shared-model-conformance")
}

fn read(dir: &Path, rel: &str) -> String {
    std::fs::read_to_string(dir.join(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
}

/// The corpus's `secret-handling` test provider: one common string attribute no core
/// provider ships, standing in for vocabulary a consumer's provider adds.
fn register_secret_handling(r: &mut TypeRegistry) -> Result<(), MetaError> {
    r.register_common_attrs(vec![AttrSchema::simple(
        "secretHandling",
        Some("string"),
        "test-only attr.",
    )])
}

fn registry_for(providers: &[String]) -> TypeRegistry {
    if providers.is_empty() {
        return default_registry().unwrap();
    }
    let mut all = core_providers();
    for p in providers {
        match p.as_str() {
            "secret-handling" => all.push(Provider::new(
                "test-secret-handling",
                &["metaobjects-core-types"],
                "",
                register_secret_handling,
            )),
            other => panic!("unknown test provider {other:?}"),
        }
    }
    let mut registry = compose_registry(&all).unwrap();
    registry.seal();
    registry
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .map(|a| a.iter().map(|s| s.as_str().unwrap().to_string()).collect())
        .unwrap_or_default()
}

#[test]
fn every_shared_model_case_publishes_or_refuses_as_in_every_port() {
    let dir = corpus_dir();
    let corpus: Value = serde_json::from_str(&read(&dir, "cases.json")).unwrap();
    let cases = corpus["cases"].as_array().unwrap();
    assert!(!cases.is_empty(), "the corpus has no cases");
    assert!(cases.iter().any(|c| c.get("expectRefusal").is_some()));
    assert!(cases.iter().any(|c| c.get("expectArtifact").is_some()));

    let mut failures = Vec::new();
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let input = &case["input"];
        let model_name = input["name"].as_str().unwrap().to_string();
        let sources = strings(&input["files"])
            .iter()
            .map(|f| {
                let path = dir.join(f);
                (path.to_string_lossy().into_owned(), read(&dir, f))
            })
            .collect();
        let request = SharedModelInput {
            name: model_name.clone(),
            sources,
            include: strings(&input["include"]),
            exclude: strings(&input["exclude"]),
            requirements: input["requirements"].as_bool().unwrap_or(false),
        };
        let registry = registry_for(&strings(&input["providers"]));
        let built = build_shared_model(&request, &registry);

        let before = failures.len();
        if let Some(refusal) = case.get("expectRefusal") {
            let want = refusal["reason"].as_str().unwrap();
            match built {
                Ok(_) => failures.push(format!("{name}: published; it should be refused ({want})")),
                Err(e) => {
                    if e.reason.as_str() != want {
                        failures.push(format!(
                            "{name}: refused as {}, expected {want}: {}",
                            e.reason.as_str(),
                            e.message
                        ));
                    }
                    if let Some(pairs) = refusal.get("pairs") {
                        let want_pairs: Vec<(String, String)> = pairs
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|p| {
                                (
                                    p["referrer"].as_str().unwrap().to_string(),
                                    p["target"].as_str().unwrap().to_string(),
                                )
                            })
                            .collect();
                        if e.pairs != want_pairs {
                            failures.push(format!(
                                "{name}: pairs {:?}, expected {want_pairs:?}",
                                e.pairs
                            ));
                        }
                    }
                }
            }
            if failures.len() == before {
                proof::prove(&format!("shared-model-conformance/cases#{name}"));
            }
            continue;
        }

        let (Some(artifact), Some(manifest)) = (
            case["expectArtifact"].as_str(),
            case["expectManifest"].as_str(),
        ) else {
            panic!("{name}: neither expectRefusal nor expectArtifact + expectManifest");
        };
        let model = match built {
            Ok(m) => m,
            Err(e) => {
                failures.push(format!(
                    "{name}: refused ({}): {}",
                    e.reason.as_str(),
                    e.message
                ));
                continue;
            }
        };
        let files = render_shared_model_files(&model, input["version"].as_str().unwrap());
        if files.artifact.0 != artifact_file_name(&model_name) {
            failures.push(format!("{name}: artifact path {}", files.artifact.0));
        }
        if files.artifact.1 != read(&dir, artifact) {
            failures.push(format!(
                "{name}: artifact bytes differ from {artifact}\n--- got ---\n{}",
                files.artifact.1
            ));
        }
        if files.manifest.0 != MANIFEST_FILE {
            failures.push(format!("{name}: manifest path {}", files.manifest.0));
        }
        let want_manifest =
            read(&dir, manifest).replace(METAMODEL_VERSION_TOKEN, METAMODEL_VERSION);
        if files.manifest.1 != want_manifest {
            failures.push(format!(
                "{name}: manifest bytes differ from {manifest}\n--- got ---\n{}",
                files.manifest.1
            ));
        }
        if failures.len() == before {
            proof::prove(&format!("shared-model-conformance/cases#{name}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}
