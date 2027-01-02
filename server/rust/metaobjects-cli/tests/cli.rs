//! `cargo meta` as cargo runs it: the real `cargo-meta` binary, started the way cargo starts
//! an external subcommand (`cargo-meta meta gen ...`) and the way a person might
//! (`cargo-meta gen ...`). The whole loop is here: `init`, `gen`, `verify`, `eject` and
//! `eject --undo`, with the exit statuses the other ports' tools share.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::PathBuf;
use std::process::{Command, Output};
use std::sync::{Mutex, MutexGuard};

const MODEL: &str = r#"{ "metadata.root": { "package": "shop", "children": [
  { "object.entity": { "name": "Order", "children": [
    { "source.rdb": { "@table": "orders" } },
    { "field.long": { "name": "id" } },
    { "identity.primary": { "name": "pk", "@fields": ["id"] } },
    { "field.string": { "name": "note" } }
  ] } }
] } }"#;

struct Project(PathBuf);

impl Project {
    fn new(tag: &str) -> Self {
        let base = std::env::var_os("DEV_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!("mo-cli-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".metaobjects")).unwrap();
        std::fs::create_dir_all(dir.join("metaobjects")).unwrap();
        std::fs::write(
            dir.join(".metaobjects/config.json"),
            r#"{ "schema_version": 1 }"#,
        )
        .unwrap();
        std::fs::write(dir.join("metaobjects/meta.shop.json"), MODEL).unwrap();
        Project(dir)
    }

    /// An empty directory: no project yet.
    fn empty(tag: &str) -> Self {
        let p = Self::new(tag);
        std::fs::remove_dir_all(p.0.join(".metaobjects")).unwrap();
        std::fs::remove_dir_all(p.0.join("metaobjects")).unwrap();
        p
    }

    fn run(&self, args: &[&str]) -> Output {
        self.run_env(args, &[])
    }

    fn run_env(&self, args: &[&str], env: &[(&str, &str)]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_cargo-meta"))
            .args(args)
            .current_dir(&self.0)
            // The suite's own environment must not decide what a test sees.
            .env_remove("CI")
            // An owned generator crate is a real cargo build: keep it under the target
            // directory the suite was built into (the workspace's unless one was chosen), so
            // the engine builds once across runs, and unoptimized.
            .env(
                "CARGO_TARGET_DIR",
                std::env::var_os("CARGO_TARGET_DIR")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../target"))
                    .join("owned-check"),
            )
            .env("CARGO_PROFILE_DEV_OPT_LEVEL", "0")
            .env_remove("CARGO_ENCODED_RUSTFLAGS")
            .envs(env.iter().copied())
            .output()
            .expect("cargo-meta starts")
    }

    fn read(&self, rel: &str) -> String {
        std::fs::read_to_string(self.0.join(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
    }

    fn write(&self, rel: &str, text: &str) {
        let path = self.0.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn exists(&self, rel: &str) -> bool {
        self.0.join(rel).exists()
    }

    /// Every generated file with its bytes.
    fn generated(&self) -> std::collections::BTreeMap<String, String> {
        fn walk(
            dir: &std::path::Path,
            base: &std::path::Path,
            out: &mut std::collections::BTreeMap<String, String>,
        ) {
            for e in std::fs::read_dir(dir).unwrap().filter_map(Result::ok) {
                let path = e.path();
                if path.is_dir() {
                    walk(&path, base, out);
                } else {
                    let rel = path
                        .strip_prefix(base)
                        .unwrap()
                        .to_string_lossy()
                        .into_owned();
                    out.insert(rel, std::fs::read_to_string(&path).unwrap());
                }
            }
        }
        let mut out = std::collections::BTreeMap::new();
        walk(&self.0.join("generated"), &self.0, &mut out);
        out
    }
}

/// Held by a test that builds its owned crate. They share one target directory and one crate
/// name, so side by side one test could run the binary another had just built.
fn owned_builds_one_at_a_time() -> MutexGuard<'static, ()> {
    static ONE: Mutex<()> = Mutex::new(());
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

fn ok(o: &Output) -> String {
    assert!(
        o.status.success(),
        "exit {:?}\n{}\n{}",
        o.status.code(),
        text(&o.stdout),
        text(&o.stderr)
    );
    text(&o.stdout)
}

#[test]
fn cargo_meta_gen_writes_the_crates_then_skips() {
    let p = Project::new("gen");
    let out = ok(&p.run(&["meta", "gen", "--timings"]));
    assert!(out.contains("gen: ") && out.contains(" created"), "{out}");
    assert!(out.contains("render") && out.contains("write"), "{out}");
    assert!(
        out.contains("  created generated/shop/src/order.rs"),
        "{out}"
    );
    assert!(
        out.contains("changed crates: ") && out.contains("cargo check -p "),
        "{out}"
    );
    let order = p.read("generated/shop/src/order.rs");
    assert!(order.contains("pub struct Order"), "{order}");
    assert!(order.contains("pub note: Option<String>"), "{order}");

    let out = ok(&p.run(&["meta", "gen"]));
    assert!(out.contains("skipped, nothing changed"), "{out}");
    assert!(
        !out.contains("changed crates"),
        "a skip reports no change: {out}"
    );
}

#[test]
fn the_direct_spelling_works_and_out_moves_the_output() {
    let p = Project::new("direct");
    ok(&p.run(&["gen", "--out", "crates"]));
    assert!(p.exists("crates/shop/Cargo.toml"));
    assert!(!p.exists("generated"));
    // verify takes the same --out, or it would look in the default place.
    ok(&p.run(&["verify", "--out", "crates"]));
    assert_eq!(p.run(&["verify"]).status.code(), Some(1));
}

#[test]
fn a_hand_edit_makes_gen_fail_and_name_the_file() {
    let p = Project::new("edit");
    ok(&p.run(&["meta", "gen"]));
    p.write("generated/shop/src/order.rs", "// mine\n");
    let r = p.run(&["meta", "gen", "--force"]);
    assert_eq!(r.status.code(), Some(1));
    assert!(
        text(&r.stderr).contains("generated/shop/src/order.rs"),
        "{}",
        text(&r.stderr)
    );
    assert_eq!(p.read("generated/shop/src/order.rs"), "// mine\n");
}

#[test]
fn a_model_that_does_not_load_exits_1_and_writes_nothing() {
    let p = Project::new("broken");
    p.write("metaobjects/meta.shop.json", "{ not json");
    for command in ["gen", "verify"] {
        let r = p.run(&["meta", command]);
        assert_eq!(r.status.code(), Some(1), "{command}");
        assert!(!text(&r.stderr).is_empty());
    }
    assert!(!p.exists("generated"));
}

#[test]
fn usage_errors_exit_2_and_help_exits_0() {
    let p = Project::new("usage");
    assert_eq!(p.run(&["meta", "frobnicate"]).status.code(), Some(2));
    let r = p.run(&["meta", "gen", "--nope"]);
    assert_eq!(r.status.code(), Some(2));
    assert!(
        text(&r.stderr).contains("unknown flag --nope for `cargo meta gen`. Valid flags: --force,"),
        "{}",
        text(&r.stderr)
    );
    assert!(!p.exists("generated"), "a usage error writes nothing");
    let h = p.run(&["meta", "--help"]);
    assert!(h.status.success());
    assert!(text(&h.stdout).contains("cargo meta gen"));
    let v = p.run(&["meta", "--version"]);
    assert_eq!(text(&v.stdout), concat!(env!("CARGO_PKG_VERSION"), "\n"));
}

fn expected_init_config(port: &str) -> serde_json::Value {
    let fixture =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/init-config.json");
    let spec: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(&fixture).expect("read fixtures/init-config.json"),
    )
    .expect("parse fixtures/init-config.json");
    let mut expected = spec["shared"]
        .as_object()
        .expect("fixtures/init-config.json must have object `shared`")
        .clone();
    if let Some(extra) = spec
        .get("portSpecific")
        .and_then(|p| p.get(port))
        .and_then(|p| p.get("extra"))
        .and_then(|e| e.as_object())
    {
        for (k, v) in extra {
            assert!(
                !expected.contains_key(k),
                "portSpecific.{port}.extra overlaps shared key {k}"
            );
            expected.insert(k.clone(), v.clone());
        }
    }
    serde_json::Value::Object(expected)
}

#[test]
fn init_scaffolds_a_project_that_loads_and_never_overwrites() {
    let p = Project::empty("init");
    let out = ok(&p.run(&["meta", "init"]));
    for rel in [
        ".metaobjects/config.json",
        ".metaobjects/.gitignore",
        "metaobjects/meta.app.yaml",
        "metaobjects.config.json",
    ] {
        assert!(out.contains(&format!("wrote {rel}")), "{out}");
        assert!(p.exists(rel));
    }
    assert!(out.contains("next: "), "{out}");
    let config: serde_json::Value =
        serde_json::from_str(&p.read(".metaobjects/config.json")).unwrap();
    assert_eq!(config, expected_init_config("rust"));

    // The scaffold is a project the tool itself accepts, and an empty model is in sync.
    ok(&p.run(&["meta", "gen"]));
    ok(&p.run(&["meta", "verify", "--full"]));

    // A second init changes nothing and says so.
    p.write(".metaobjects/config.json", "{ \"schema_version\": 1 }");
    let out = ok(&p.run(&["meta", "init"]));
    assert!(
        out.contains("kept .metaobjects/config.json (already exists)"),
        "{out}"
    );
    assert!(!out.contains("wrote "), "{out}");
    assert_eq!(
        p.read(".metaobjects/config.json"),
        "{ \"schema_version\": 1 }"
    );
}

#[test]
fn init_writes_the_generator_list_and_gen_list_shows_it_against_what_is_available() {
    let p = Project::empty("init-list");
    ok(&p.run(&["meta", "init"]));
    let list: serde_json::Value = serde_json::from_str(&p.read("metaobjects.config.json")).unwrap();
    assert_eq!(
        list["generators"],
        serde_json::json!([
            "entity",
            "rules-names",
            "contract-types",
            "repository",
            "service",
            "client",
            "commands",
            "render-helper",
            "output-parser",
            "output-prompt"
        ])
    );
    let out = ok(&p.run(&["meta", "gen", "--list"]));
    assert!(
        out.contains("metaobjects.config.json runs: entity, rules-names, contract-types, repository, service, client, commands, render-helper, output-parser, output-prompt"),
        "{out}"
    );
    assert_eq!(out.matches("[configured]").count(), 10, "{out}");
    assert_eq!(out.matches("[not configured]").count(), 9, "{out}");
    assert!(
        out.contains("(layer: docs) [not configured] [package-only]"),
        "docs-site is listed as package-only: {out}"
    );
    // An edited list is never overwritten by a second init.
    p.write(
        "metaobjects.config.json",
        "{ \"generators\": [\"entity\"] }",
    );
    let out = ok(&p.run(&["meta", "init"]));
    assert!(
        out.contains("kept metaobjects.config.json (already exists)"),
        "{out}"
    );
    let out = ok(&p.run(&["meta", "gen", "--list"]));
    assert!(out.contains("runs: entity\n"), "{out}");
    assert_eq!(out.matches("[not configured]").count(), 18, "{out}");
}

#[test]
fn the_generator_list_changes_what_runs_without_an_eject() {
    let p = Project::new("list-narrows");
    ok(&p.run(&["meta", "gen"]));
    let full = p.generated();
    assert!(full.keys().any(|k| k.contains("shop_client/")), "{full:?}");
    assert!(full.keys().any(|k| k.contains("shop_cli/")), "{full:?}");

    // Leave `commands` out: its crates are swept, the rest is untouched.
    p.write(
        "metaobjects.config.json",
        "{ \"generators\": [\"entity\", \"client\"] }",
    );
    ok(&p.run(&["meta", "gen"]));
    let narrowed = p.generated();
    assert!(
        !narrowed.keys().any(|k| k.contains("shop_cli/")),
        "{narrowed:?}"
    );
    assert!(narrowed.keys().any(|k| k.contains("shop_client/")));
    ok(&p.run(&["meta", "verify", "--full"]));
    assert!(!p.exists("codegen"), "no eject happened");

    // `--generators` picks from the list, not past it.
    let out = p.run(&["meta", "gen", "--generators", "commands"]);
    assert_eq!(out.status.code(), Some(1));
    let err = text(&out.stderr);
    assert!(
        err.contains("commands is not in the \"generators\" list"),
        "{err}"
    );

    // Put it back and the crates come back.
    p.write(
        "metaobjects.config.json",
        "{ \"generators\": [\"entity\", \"rules-names\", \"contract-types\", \"repository\", \"service\", \"client\", \"commands\"] }",
    );
    ok(&p.run(&["meta", "gen"]));
    assert_eq!(p.generated(), full);
}

#[test]
fn a_generator_list_that_cannot_be_used_fails_by_name_and_writes_nothing() {
    let p = Project::new("list-bad");
    for (list, wants) in [
        (
            "{ \"generators\": [\"nope\"] }",
            "\"nope\", which is not available",
        ),
        (
            "{ \"generators\": [\"client\"] }",
            "\"client\" without \"entity\"",
        ),
        (
            "{ \"generators\": [\"entity\"], \"layers\": [] }",
            "unknown key \"layers\"",
        ),
        ("{ \"generators\": ", "not valid JSON"),
    ] {
        p.write("metaobjects.config.json", list);
        for args in [
            vec!["meta", "gen"],
            vec!["meta", "verify"],
            vec!["meta", "gen", "--list"],
        ] {
            let out = p.run(&args);
            assert_eq!(out.status.code(), Some(1), "{list} {args:?}");
            let err = text(&out.stderr);
            assert!(err.contains(wants), "{list}: {err}");
            assert!(err.contains("metaobjects.config.json"), "{err}");
        }
        assert!(!p.exists("generated"), "nothing written for {list}");
    }
}

#[test]
fn init_does_not_add_an_empty_model_beside_one_that_exists() {
    let p = Project::new("init-existing");
    std::fs::remove_dir_all(p.0.join(".metaobjects")).unwrap();
    let out = ok(&p.run(&["meta", "init"]));
    assert!(out.contains("wrote .metaobjects/config.json"), "{out}");
    assert!(!p.exists("metaobjects/meta.app.yaml"));
    assert_eq!(p.run(&["meta", "init", "stray"]).status.code(), Some(2));
}

#[test]
fn verify_is_clean_after_gen_names_drift_and_writes_nothing() {
    let p = Project::new("verify");
    // Before any gen every file is missing.
    let r = p.run(&["meta", "verify"]);
    assert_eq!(r.status.code(), Some(1));
    assert!(
        text(&r.stderr).contains("  missing: generated/shop/src/order.rs"),
        "{}",
        text(&r.stderr)
    );
    assert!(
        !p.exists("generated") && !p.exists(".metaobjects/.gen-state"),
        "verify writes nothing"
    );

    ok(&p.run(&["meta", "gen"]));
    let out = ok(&p.run(&["meta", "verify"]));
    assert!(
        out.contains("unchanged since the last gen; pass --full"),
        "{out}"
    );
    let out = ok(&p.run(&["meta", "verify", "--codegen", "--full"]));
    assert!(
        out.contains("cargo meta verify: in sync (") && out.contains("file(s))."),
        "{out}"
    );
    // A build server always renders.
    let out = ok(&p.run_env(&["meta", "verify"], &[("CI", "true")]));
    assert!(out.contains("file(s))."), "{out}");

    p.write("generated/shop/src/order.rs", "// mine\n");
    let before = p.generated();
    let r = p.run(&["meta", "verify"]);
    assert_eq!(r.status.code(), Some(1));
    let err = text(&r.stderr);
    assert!(
        err.contains("error: generated code is out of sync with metadata."),
        "{err}"
    );
    assert!(
        err.contains("  drifted: generated/shop/src/order.rs"),
        "{err}"
    );
    assert!(
        err.contains("regenerate (cargo meta gen) and commit the result."),
        "{err}"
    );
    assert_eq!(p.generated(), before);

    assert_eq!(p.run(&["meta", "verify", "--db"]).status.code(), Some(2));
}

#[test]
fn verify_warns_about_an_old_name_no_tool_renames_and_still_succeeds() {
    let renamed = MODEL.replace(
        "] } }\n] } }",
        "] } },\n  { \"object.entity\": { \"name\": \"Tag\", \"@collectionName\": \"tags\", \"@renamedFrom\": { \"collectionName\": \"labels\" }, \"children\": [ { \"field.long\": { \"name\": \"id\" } }, { \"identity.primary\": { \"name\": \"id\", \"@fields\": [\"id\"] } } ] } }\n] } }",
    );
    assert_ne!(renamed, MODEL);
    let p = Project::new("renames");
    p.write("metaobjects/meta.shop.json", &renamed);
    ok(&p.run(&["meta", "gen"]));
    for args in [
        &["meta", "verify"][..],
        &["meta", "verify", "--templates"][..],
    ] {
        let r = p.run(args);
        let err = text(&r.stderr);
        assert_eq!(r.status.code(), Some(0), "{err}");
        assert_eq!(
            err.matches("  WARN_RENAMED_FROM_NOT_APPLIED: ").count(),
            1,
            "{err}"
        );
    }
}

#[test]
fn an_object_that_goes_away_has_its_files_removed_unless_one_was_edited() {
    let two = MODEL.replace(
        "] } }\n] } }",
        "] } },\n  { \"object.value\": { \"name\": \"Tag\", \"children\": [ { \"field.string\": { \"name\": \"label\" } } ] } }\n] } }",
    );
    assert_ne!(two, MODEL);
    let p = Project::new("orphan");
    p.write("metaobjects/meta.shop.json", &two);
    ok(&p.run(&["meta", "gen"]));
    assert!(p.exists("generated/shop/src/tag.rs"));

    // Pristine: gen removes it and the change report says so.
    p.write("metaobjects/meta.shop.json", MODEL);
    let r = p.run(&["meta", "verify"]);
    assert!(
        text(&r.stderr).contains(
            "  extra:   generated/shop/src/tag.rs (no generator emits it any more; gen deletes it)"
        ),
        "{}",
        text(&r.stderr)
    );
    let out = ok(&p.run(&["meta", "gen"]));
    assert!(out.contains("  removed generated/shop/src/tag.rs"), "{out}");
    assert!(!p.exists("generated/shop/src/tag.rs"));
    ok(&p.run(&["meta", "verify", "--full"]));

    // Edited: gen refuses to delete it, exits 1, and keeps saying so until it is dealt with.
    p.write("metaobjects/meta.shop.json", &two);
    ok(&p.run(&["meta", "gen"]));
    p.write("generated/shop/src/tag.rs", "// my notes\n");
    p.write("metaobjects/meta.shop.json", MODEL);
    for _ in 0..2 {
        let r = p.run(&["meta", "gen"]);
        assert_eq!(r.status.code(), Some(1));
        assert!(
            text(&r.stderr).contains("generated/shop/src/tag.rs"),
            "{}",
            text(&r.stderr)
        );
        assert_eq!(p.read("generated/shop/src/tag.rs"), "// my notes\n");
    }
    let err = text(&p.run(&["meta", "verify"]).stderr);
    assert!(err.contains("and it was edited by hand)"), "{err}");
    assert!(
        err.contains("`cargo meta gen` will NOT delete them"),
        "{err}"
    );
    std::fs::remove_file(p.0.join("generated/shop/src/tag.rs")).unwrap();
    ok(&p.run(&["meta", "gen"]));
    ok(&p.run(&["meta", "verify", "--full"]));
}

#[test]
fn gen_list_names_the_generators_and_how_an_owned_copy_compares() {
    let p = Project::new("list");
    let out = ok(&p.run(&["meta", "gen", "--list"]));
    for name in [
        "entity",
        "client",
        "commands",
        "render-helper",
        "output-parser",
        "output-prompt",
        "metamodel-docs",
    ] {
        assert!(
            out.lines().any(|l| l.starts_with(&format!("{name} - "))),
            "{out}"
        );
    }
    assert!(!out.contains("owned"), "{out}");
    assert!(!p.exists("generated"), "--list generates nothing");
    ok(&p.run(&["meta", "eject", "entity"]));
    let out = ok(&p.run(&["meta", "eject", "--list"]));
    assert!(out.contains("[owned: identical]"), "{out}");
    let copy = p.read("codegen/generators/entity.rs");
    p.write(
        "codegen/generators/entity.rs",
        &format!("{copy}\n// mine\n"),
    );
    let out = ok(&p.run(&["meta", "gen", "--list"]));
    assert!(
        out.contains("[owned: DIFFERS: 0 behind, 1 of your own]"),
        "{out}"
    );
}

/// The manifest `eject` writes names no machine: not the checkout the binary was built in, and
/// not the user's home. The default is the exact crates.io release; `--engine` is a choice.
#[test]
fn eject_writes_a_manifest_that_names_no_machine_and_takes_the_engine_by_flag() {
    let built_in = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    let version = env!("CARGO_PKG_VERSION");

    let p = Project::new("eject-engine-default");
    let out = ok(&p.run(&["meta", "eject", "entity"]));
    let manifest = p.read("codegen/Cargo.toml");
    assert!(!manifest.contains(&built_in), "{manifest}");
    assert!(!out.contains(&built_in), "{out}");
    assert!(
        !manifest
            .lines()
            .any(|l| !l.starts_with('#') && l.contains("{ path =")),
        "{manifest}"
    );
    for name in ["metaobjects", "metaobjects-cli", "metaobjects-codegen"] {
        assert!(
            manifest.contains(&format!("{name} = \"={version}\"")),
            "{name}: {manifest}"
        );
    }
    assert!(
        out.contains(&format!("the engine is crates.io, exactly {version}")),
        "{out}"
    );

    // A checkout named relative to the project root is written relative to `codegen/`.
    let p = Project::new("eject-engine-path");
    ok(&p.run(&[
        "meta",
        "eject",
        "entity",
        "--engine",
        "../checkout/server/rust",
    ]));
    let manifest = p.read("codegen/Cargo.toml");
    assert!(
        manifest.contains("metaobjects = { path = \"../../checkout/server/rust/metaobjects\" }"),
        "{manifest}"
    );
    assert!(!manifest.contains(&built_in), "{manifest}");

    // A git revision.
    let p = Project::new("eject-engine-git");
    ok(&p.run(&[
        "meta",
        "eject",
        "entity",
        "--engine=https://example.com/mo.git#abc123",
    ]));
    let manifest = p.read("codegen/Cargo.toml");
    assert!(
        manifest.contains(
            "metaobjects-codegen = { git = \"https://example.com/mo.git\", rev = \"abc123\" }"
        ),
        "{manifest}"
    );
}

#[test]
fn eject_copies_the_generator_never_overwrites_and_undo_takes_back_only_identical_copies() {
    let p = Project::new("eject");
    assert_eq!(p.run(&["meta", "eject"]).status.code(), Some(2));
    let r = p.run(&["meta", "eject", "entity", "nope"]);
    assert_eq!(r.status.code(), Some(2));
    assert!(
        text(&r.stderr).contains(
            "unknown or non-ejectable generator(s): nope; ejectable: entity, names, rules-names, contract-types, repository, service, service-routes, client, commands, render-helper, output-parser, output-prompt, requirement-tests, security-tests, shared-model, metamodel-docs, requirements, agent-docs"
        ),
        "{}",
        text(&r.stderr)
    );
    assert!(
        !p.exists("codegen"),
        "every name is checked before anything is written"
    );
    let r = p.run(&["meta", "eject", "docs-site"]);
    assert_eq!(r.status.code(), Some(2));
    assert!(
        text(&r.stderr).contains("docs-site stays in the package and has no copy to eject")
            && text(&r.stderr).contains("codegen/docs-site/"),
        "{}",
        text(&r.stderr)
    );

    let out = ok(&p.run(&["meta", "eject", "entity"]));
    assert!(
        out.contains("ejected entity -> codegen/generators/entity.rs [created]"),
        "{out}"
    );
    for rel in [
        "codegen/Cargo.toml",
        "codegen/main.rs",
        "codegen/generators/entity.rs",
    ] {
        assert!(p.exists(rel), "{rel}");
    }
    assert!(
        p.read("codegen/main.rs")
            .contains("Box::new(generators::entity::EntityGenerator)")
    );

    // A second eject refuses; --force replaces the copy and still never touches the two
    // files the adopter owns outright.
    p.write("codegen/main.rs", "// my list\n");
    let r = p.run(&["meta", "eject", "entity"]);
    assert_eq!(r.status.code(), Some(1));
    assert!(
        text(&r.stderr).contains("already owned: codegen/generators/entity.rs"),
        "{}",
        text(&r.stderr)
    );
    p.write("codegen/generators/entity.rs", "// edited\n");
    let out = ok(&p.run(&["meta", "eject", "entity", "--force"]));
    assert!(out.contains("[replaced]"), "{out}");
    assert!(out.contains("replace `Box::new(metaobjects_codegen::EntityGenerator)` with `Box::new(generators::entity::EntityGenerator)`"), "{out}");
    assert_eq!(p.read("codegen/main.rs"), "// my list\n");
    assert!(
        p.read("codegen/generators/entity.rs")
            .contains("pub struct EntityGenerator")
    );

    // --force over a copy that already matches the reference compares and writes nothing:
    // the file keeps an old modified time it would lose to a rewrite.
    let copy = p.0.join("codegen/generators/entity.rs");
    let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
    std::fs::File::options()
        .write(true)
        .open(&copy)
        .and_then(|f| f.set_modified(old))
        .expect("set mtime");
    let out = ok(&p.run(&["meta", "eject", "entity", "--force"]));
    assert!(out.contains("[unchanged]"), "{out}");
    assert_eq!(
        std::fs::metadata(&copy)
            .and_then(|m| m.modified())
            .expect("mtime"),
        old,
        "an identical copy is not rewritten"
    );

    // Undo: a copy that differs is refused by name; an identical one is removed.
    p.write("codegen/generators/entity.rs", "// edited\n");
    let r = p.run(&["meta", "eject", "--undo", "entity"]);
    assert_eq!(r.status.code(), Some(2));
    assert!(p.exists("codegen/generators/entity.rs"));
    let out = ok(&p.run(&["meta", "eject", "--undo"]));
    assert!(out.contains("nothing was removed"), "{out}");
    ok(&p.run(&["meta", "eject", "entity", "--force"]));
    let out = ok(&p.run(&["meta", "eject", "--undo"]));
    assert!(
        out.contains("removed codegen/generators/entity.rs"),
        "{out}"
    );
    assert!(out.contains("replace `Box::new(generators::entity::EntityGenerator)` with `Box::new(metaobjects_codegen::EntityGenerator)`"), "{out}");
    assert!(!p.exists("codegen/generators"));
    assert_eq!(
        p.read("codegen/main.rs"),
        "// my list\n",
        "undo never edits the list"
    );
    let r = p.run(&["meta", "eject", "--undo", "entity"]);
    assert_eq!(
        r.status.code(),
        Some(2),
        "nothing to undo for a named generator is a usage error"
    );
}

/// The ADR-0034 depth test. Ejected alone, the copy builds against the engine it was copied
/// from and writes byte-for-byte what the shipped generator writes; an edit to the copy
/// reaches the output through the same `cargo meta gen`; and `verify` runs the owned crate
/// too, so the gate and the generator can never disagree about what is current.
#[test]
fn an_ejected_generator_builds_and_writes_what_the_shipped_one_writes() {
    let _turn = owned_builds_one_at_a_time();
    let shipped = Project::new("owned-shipped");
    ok(&shipped.run(&["meta", "gen"]));

    for crate_file in [
        "shop/src/order.rs",
        "shop_client/src/order.rs",
        "shop_cli/src/order.rs",
    ] {
        assert!(
            shipped.exists(&format!("generated/{crate_file}")),
            "every generator has output to compare"
        );
    }

    // Each generator ejected ALONE: a copy that leaned on a sibling generator's module, or on
    // anything outside the engine, would not build here.
    let own = |name: &str| {
        let p = Project::new(&format!("owned-{name}"));
        // The code under test is this checkout's, so the scratch crate builds against it, not a release.
        let engine = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        ok(&p.run(&["meta", "eject", name, "--engine", engine.to_str().unwrap()]));
        // The scratch crate resolves the versions the repository pins, without the network.
        std::fs::copy(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../Cargo.lock"),
            p.0.join("codegen/Cargo.lock"),
        )
        .unwrap();
        let out = ok(&p.run(&["meta", "gen"]));
        assert!(out.contains(" created"), "{out}");
        assert!(
            out.contains(&format!(
                "note: the owned copy of {name} is identical to the shipped generator"
            )),
            "{out}"
        );
        assert_eq!(p.generated(), shipped.generated(), "{name}");
        let out = ok(&p.run(&["meta", "gen"]));
        assert!(out.contains("skipped, nothing changed"), "{out}");
        ok(&p.run(&["meta", "verify", "--full"]));
        p
    };
    own("client");
    own("commands");
    let p = own("entity");

    // Own it: change what the copy emits.
    let copy = p.read("codegen/generators/entity.rs");
    let edited = copy.replace("pub const fn as_str(self)", "pub const fn wire_name(self)");
    assert_ne!(
        edited, copy,
        "the marker this test edits is still in the generator"
    );
    p.write("codegen/generators/entity.rs", &edited);
    // The gate sees the edit before gen runs: the output on disk is now stale.
    let stale = MODEL.replace(
        r#"{ "field.string": { "name": "note" } }"#,
        r#"{ "field.string": { "name": "note" } }, { "field.enum": { "name": "state", "@values": ["open", "done"] } }"#,
    );
    assert_ne!(stale, MODEL);
    p.write("metaobjects/meta.shop.json", &stale);
    assert_eq!(p.run(&["meta", "verify"]).status.code(), Some(1));
    let out = ok(&p.run(&["meta", "gen"]));
    assert!(
        out.contains("  updated generated/shop/src/order.rs"),
        "{out}"
    );
    assert!(
        !out.contains("note: the owned copy"),
        "an edited copy is not offered back: {out}"
    );
    let order = p.read("generated/shop/src/order.rs");
    assert!(
        order.contains("pub const fn wire_name(self)") && !order.contains("as_str"),
        "{order}"
    );
    ok(&p.run(&["meta", "verify"]));

    // An edit to the owned generator alone regenerates (ADR-0064, `owned-generator-edited`).
    p.write(
        "codegen/generators/entity.rs",
        &edited.replace("wire_name", "symbol"),
    );
    let out = ok(&p.run(&["meta", "gen"]));
    assert!(out.contains("did not skip: an input changed"), "{out}");
    assert!(
        p.read("generated/shop/src/order.rs")
            .contains("pub const fn symbol(self)")
    );
    proof::prove("own/eject");
}

/// Every generator of code and pages copied at once, over the model whose JSON names differ from its field names
/// (`fixtures/json-name-conformance/doors/`): the copies write what the shipped set writes, and
/// the crates they write compile.
#[test]
fn copies_of_every_generator_write_json_names_that_compile() {
    let _turn = owned_builds_one_at_a_time();
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let doors = root.join("fixtures/json-name-conformance/doors");
    let read = |rel: &str| std::fs::read_to_string(doors.join(rel)).unwrap();
    let cases: serde_json::Value = serde_json::from_str(&read("cases.json")).unwrap();
    let case = "copied-generators-compile";
    let all = cases["cases"].as_array().unwrap();
    assert!(all.iter().any(|c| c["name"] == case));
    let mut config = cases["config"].clone();
    config["schema_version"] = 1.into();
    let references = metaobjects_codegen::eject::REFERENCES;
    // `shared-model` publishes the metadata itself, and runs only with options. `docs-site` has
    // no copy, and its pages show the name of the project's folder.
    let listed = |name: &str| !matches!(name, "shared-model" | "docs-site");
    let names: Vec<&str> = references
        .iter()
        .map(|r| r.name)
        .filter(|name| listed(name))
        .collect();
    let project = |tag: &str| {
        let p = Project::new(tag);
        std::fs::remove_file(p.0.join("metaobjects/meta.shop.json")).unwrap();
        p.write("metaobjects/meta.json", &read("meta.json"));
        p.write(".metaobjects/config.json", &config.to_string());
        let template = "doors/describe.mustache";
        p.write(
            &format!("prompts/{template}"),
            &read(&format!("templates/{template}")),
        );
        p.write(
            metaobjects_codegen::generator_list::GENERATOR_LIST_FILE,
            &serde_json::json!({ "generators": names }).to_string(),
        );
        p
    };
    let shipped = project("doors-shipped");
    ok(&shipped.run(&["meta", "gen"]));
    assert!(shipped.exists("generated/acme_doors_http/src/item.rs"));

    let owned = project("doors-owned");
    let engine = this_checkout();
    for copied in references
        .iter()
        .filter(|r| !r.package_only && listed(r.name))
    {
        ok(&owned.run(&["meta", "eject", copied.name, "--engine", &engine]));
    }
    pin_the_repository_lockfile(&owned);
    ok(&owned.run(&["meta", "gen"]));
    let (copies, originals) = (owned.generated(), shipped.generated());
    let differ: Vec<&String> = originals
        .keys()
        .chain(copies.keys())
        .filter(|path| originals.get(*path) != copies.get(*path))
        .collect();
    assert!(differ.is_empty(), "{differ:?}");

    let checkout = PathBuf::from(&engine);
    owned.write(
        "Cargo.toml",
        &format!(
            "[workspace]\nresolver = \"2\"\nmembers = [\"generated/acme_*\", \"generated/meta_*\"]\nexclude = [\"codegen\"]\n\n[patch.crates-io]\nmetaobjects = {{ path = {:?} }}\nmetaobjects-render = {{ path = {:?} }}\n",
            checkout.join("metaobjects"),
            checkout.join("metaobjects-render"),
        ),
    );
    std::fs::copy(
        checkout.join("metaobjects-codegen/tests/gen-check.lock"),
        owned.0.join("Cargo.lock"),
    )
    .unwrap();
    let target = std::env::var_os("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| checkout.join("target"));
    let built = Command::new(env!("CARGO"))
        .args(["check", "-q", "--workspace"])
        .current_dir(&owned.0)
        .env("CARGO_TARGET_DIR", target)
        .output()
        .unwrap();
    ok(&built);
    proof::prove(&format!("json-name-conformance/doors/cases#{case}"));
}

/// Point the project's owned crate at this checkout's engine, offline.
fn pin_the_repository_lockfile(p: &Project) {
    std::fs::copy(
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../Cargo.lock"),
        p.0.join("codegen/Cargo.lock"),
    )
    .unwrap();
}

fn this_checkout() -> String {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    dir.to_str().unwrap().to_string()
}

/// [`MODEL`] plus a root node of the project's own type and a requirement linked to `link`.
fn constant_model(link: &str) -> String {
    MODEL.replace(
        "\n] } }",
        &format!(
            r#",
  {{ "constant.number": {{ "name": "MaxNoteLength", "@amount": "200" }} }},
  {{ "requirement.functional": {{ "name": "NotesAreShort", "@level": 1, "@statement": "A note is short.",
    "@counterexample": "A note of 201 letters is saved.",
    "@status": "planned", "@usesConstant": "{link}" }} }}
] }} }}"#
        ),
    )
}

const CONSTANT_PROVIDER: &str = r#""provider": "project-vocabulary",
            "types": [{
                "type": "constant", "subType": "number", "parents": ["metadata.root"],
                "description": "A named number the business owns.",
                "children": [{ "type": "attr", "subType": "string", "name": "amount",
                               "max": 1, "description": "The number." }]
            }],
            "extends": [
                { "type": "metadata", "subType": "root",
                  "children": [{ "type": "constant", "subType": "*", "name": "*" }] },
                { "type": "requirement", "subType": "functional",
                  "children": [{ "type": "attr", "subType": "string", "name": "usesConstant", "max": 1,
                                 "description": "The constant this requirement states.",
                                 "ref": { "targetType": "constant" } }] }
            ]
"#;

/// A project's own vocabulary, end to end: the provider lives in the owned crate, `gen` and
/// `verify` load every model with it, its links are checked, and editing it regenerates.
#[test]
fn a_projects_own_provider_reaches_every_load_of_gen_and_verify() {
    let _turn = owned_builds_one_at_a_time();
    let p = Project::new("own-provider");
    p.write(
        "metaobjects.config.json",
        r#"{ "generators": ["entity", "metamodel-docs", "requirements", "agent-docs", "docs-site",
          { "name": "shared-model", "options": { "name": "shop", "include": ["shop::Order"], "version": "1.0.0" } }] }"#,
    );
    p.write(
        "metaobjects/meta.shop.json",
        &constant_model("MaxNoteLength"),
    );

    // With nowhere to register it, the word is refused, and the error says where it goes.
    for command in [
        &["meta", "gen"][..],
        &["meta", "verify"],
        &["meta", "verify", "--templates"],
        &["meta", "verify", "--deps", "--require-implementers"],
    ] {
        let r = p.run(command);
        let err = text(&r.stderr);
        assert_eq!(r.status.code(), Some(1), "{command:?}: {err}");
        assert!(err.contains("ERR_UNKNOWN_TYPE"), "{command:?}: {err}");
        assert!(
            err.contains("`cargo meta eject --provider` writes codegen/providers.rs"),
            "{command:?}: {err}"
        );
    }

    ok(&p.run(&["meta", "eject", "--provider", "--engine", &this_checkout()]));
    ok(&p.run(&["meta", "eject", "entity", "--engine", &this_checkout()]));
    p.write(
        "codegen/main.rs",
        &p.read("codegen/main.rs")
            .replace("mod generators {", "mod generators {\n    pub mod entity;")
            .replace(
                "Box::new(metaobjects_codegen::EntityGenerator)",
                "Box::new(generators::entity::EntityGenerator)",
            ),
    );
    let starter = p.read("codegen/providers.rs");
    let provider = starter.replace(
        "\"provider\": \"project-vocabulary\",\n            \"types\": [],\n            \"extends\": []\n",
        CONSTANT_PROVIDER,
    );
    assert_ne!(provider, starter, "the starter still has the empty lists");
    p.write("codegen/providers.rs", &provider);
    pin_the_repository_lockfile(&p);

    ok(&p.run(&["meta", "gen"]));
    assert!(p.exists("generated/shop/src/order.rs"));
    let page = p.read("generated/metamodel/types/constant.md");
    assert!(page.contains("project-vocabulary"), "{page}");
    let providers = p.read("generated/metamodel/providers.md");
    assert!(
        providers.contains("This project's own types and attributes.")
            && providers.contains("`constant.number`")
            && providers.contains("@usesConstant"),
        "{providers}"
    );
    assert!(p.exists("generated/shop.metaobjects.json"));
    ok(&p.run(&["meta", "verify", "--full"]));
    ok(&p.run(&["meta", "verify", "--templates"]));
    let out = ok(&p.run(&["meta", "gen"]));
    assert!(out.contains("skipped, nothing changed"), "{out}");

    // The project's own link is checked like a built-in one, by both commands.
    for (link, code) in [
        ("MaxNoteLenght", "ERR_REF_UNRESOLVED"),
        ("Order", "ERR_REF_WRONG_KIND"),
    ] {
        p.write("metaobjects/meta.shop.json", &constant_model(link));
        for command in ["gen", "verify"] {
            let r = p.run(&["meta", command]);
            let err = text(&r.stderr);
            assert_eq!(r.status.code(), Some(1), "{command} {link}: {err}");
            assert!(err.contains(code), "{command} {link}: {err}");
        }
    }
    p.write(
        "metaobjects/meta.shop.json",
        &constant_model("MaxNoteLength"),
    );

    // An edit to the provider alone regenerates.
    p.write(
        "codegen/providers.rs",
        &provider.replace("A named number the business owns.", "A number with a name."),
    );
    let out = ok(&p.run(&["meta", "gen"]));
    assert!(out.contains("did not skip: an input changed"), "{out}");
    assert!(
        p.read("generated/metamodel/types/constant.md")
            .contains("A number with a name.")
    );
}

/// `eject --provider` alone: every generator stays the shipped one, so the output does too,
/// and nothing the adopter wrote is changed.
#[test]
fn eject_provider_scaffolds_a_crate_that_generates_what_the_shipped_one_does() {
    let _turn = owned_builds_one_at_a_time();
    let shipped = Project::new("provider-shipped");
    ok(&shipped.run(&["meta", "gen"]));
    let p = Project::new("provider-only");
    let out = ok(&p.run(&["meta", "eject", "--provider", "--engine", &this_checkout()]));
    assert!(out.contains("wrote codegen/providers.rs"), "{out}");
    pin_the_repository_lockfile(&p);
    ok(&p.run(&["meta", "gen"]));
    assert_eq!(p.generated(), shipped.generated());

    let r = p.run(&["meta", "eject", "--provider"]);
    assert_eq!(r.status.code(), Some(1));
    assert!(text(&r.stderr).contains("already exists and is yours"));
    let r = p.run(&["meta", "eject", "--provider", "entity"]);
    assert_eq!(r.status.code(), Some(2));

    // Beside an owned generator the crate is the adopter's: only the lines to add are printed.
    let q = Project::new("provider-second");
    ok(&q.run(&["meta", "eject", "entity"]));
    let main = q.read("codegen/main.rs");
    let out = ok(&q.run(&["meta", "eject", "--provider"]));
    assert!(
        out.contains("add `mod providers;`") && out.contains("owned_main_with_providers"),
        "{out}"
    );
    assert_eq!(q.read("codegen/main.rs"), main);
    // And taking the generator back does not advise deleting the vocabulary with it.
    let out = ok(&q.run(&["meta", "eject", "--undo"]));
    assert!(out.contains("Keep the codegen/ directory"), "{out}");
}

/// A stand-in owned crate with no dependencies, so the build is the compiler alone.
fn own_a_crate(p: &Project, package: &str, main: &str) {
    p.write(
        "codegen/Cargo.toml",
        &format!(
            "[package]\nname = \"{package}\"\nversion = \"0.0.0\"\nedition = \"2024\"\n\n\
             [[bin]]\nname = \"{package}\"\npath = \"main.rs\"\n\n[workspace]\n"
        ),
    );
    p.write("codegen/main.rs", main);
}

#[test]
fn an_owned_crate_that_breaks_exits_1_and_its_own_answers_pass_through() {
    // The contract is the one `docs/ports/rust.md` states: 0 in sync or done, 1 a failure or
    // drift, 2 a usage error. cargo answers 101 for a build that failed and Rust answers 101
    // for a panic; a script that reads 1 as "drift or failure" must not meet either.
    let broken = [
        (
            "panics",
            "fn main() {\n    panic!(\"a generator panicked\");\n}\n",
        ),
        (
            "does-not-compile",
            "fn main() {\n    let x: u32 = \"not a number\";\n}\n",
        ),
        (
            "exits-101",
            "fn main() {\n    std::process::exit(101);\n}\n",
        ),
        ("exits-3", "fn main() {\n    std::process::exit(3);\n}\n"),
    ];
    for (tag, main) in broken {
        let p = Project::new(&format!("owned-broken-{tag}"));
        own_a_crate(&p, &format!("codegen-{tag}"), main);
        for command in ["gen", "verify"] {
            let r = p.run(&["meta", command]);
            assert_eq!(
                r.status.code(),
                Some(1),
                "{tag}: `{command}` must fail with 1\n{}",
                text(&r.stderr)
            );
        }
        // What went wrong is still on the screen.
        let said = text(&p.run(&["meta", "gen"]).stderr);
        if tag == "panics" {
            assert!(said.contains("a generator panicked"), "{said}");
        }
        if tag == "does-not-compile" {
            assert!(said.contains("mismatched types"), "{said}");
        }
    }
    for code in [0, 1, 2] {
        let p = Project::new(&format!("owned-answers-{code}"));
        own_a_crate(
            &p,
            &format!("codegen-answers-{code}"),
            &format!("fn main() {{\n    std::process::exit({code});\n}}\n"),
        );
        assert_eq!(p.run(&["meta", "gen"]).status.code(), Some(code));
    }
}

/// An order with a lifecycle whose `archived` state nothing reaches.
const LIFECYCLE_MODEL: &str = r#"{ "metadata.root": { "package": "shop", "children": [
  { "object.entity": { "name": "Order", "children": [
    { "source.rdb": { "@table": "orders" } },
    { "field.long": { "name": "id" } },
    { "identity.primary": { "name": "pk", "@fields": ["id"] } },
    { "field.enum": { "name": "status", "@values": ["open", "closed", "archived"], "@default": "open",
      "children": [
        { "transition.action": { "name": "close", "@from": ["open"], "@to": "closed", "@public": true } }
      ] } }
  ] } }
] } }"#;

#[test]
fn verify_runs_the_rules_gate_and_a_setting_decides_whether_a_finding_fails_it() {
    // A model with no operation and no transition prints nothing about rules.
    let p = Project::new("rules-silent");
    p.run(&["meta", "gen"]);
    let r = p.run(&["meta", "verify"]);
    assert_eq!(r.status.code(), Some(0), "{}", text(&r.stderr));
    assert!(
        !text(&r.stderr).contains("verify — rules:"),
        "{}",
        text(&r.stderr)
    );

    // A lifecycle is summarised on every run, and an unreachable state is a warning by default.
    let p = Project::new("rules");
    std::fs::write(p.0.join("metaobjects/meta.shop.json"), LIFECYCLE_MODEL).unwrap();
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "a warning never fails: {err}");
    assert!(
        err.contains(
            "cargo meta verify — rules: 0 operation(s), 1 lifecycle(s) with 1 transition(s)."
        ),
        "{err}"
    );
    assert!(
        err.contains("WARN_LIFECYCLE_UNREACHABLE_STATE [shop::Order.status]: state \"archived\" of \"status\""),
        "{err}"
    );
    assert!(!err.contains("error(s)"), "{err}");

    // `verify.lifecycle.unreachable: error` turns the same finding into a failure.
    std::fs::write(
        p.0.join(".metaobjects/config.json"),
        r#"{ "schema_version": 1, "verify": { "lifecycle": { "unreachable": "error" } } }"#,
    )
    .unwrap();
    let r = p.run(&["meta", "verify"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(1), "{err}");
    assert!(
        err.contains("cargo meta verify — rules: 1 error(s)."),
        "{err}"
    );

    // `--codegen` is the generated-code gate alone: no rules lines, and a rules error does not fail it.
    let r = p.run(&["meta", "verify", "--codegen"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "{err}");
    assert!(
        !err.contains("rules:") && !err.contains("WARN_LIFECYCLE"),
        "{err}"
    );
    assert!(!err.contains("model rules"), "{err}");
}

/// A system whose API no app provides (`ERR_API_NO_PROVIDER`, ADR-0070 Amendment 5).
const SYSTEMS_MODEL: &str = r#"{ "metadata.root": { "package": "shop", "children": [
  { "system.software": { "name": "Shop", "children": [
    { "app.service": { "name": "web" } }
  ] } },
  { "api.operational": { "name": "ShopApi", "children": [
    { "operation.query": { "name": "listOrders", "@outputRef": "Order", "@many": true } }
  ] } },
  { "object.entity": { "name": "Order", "children": [
    { "source.rdb": { "@table": "orders" } },
    { "field.long": { "name": "id" } },
    { "identity.primary": { "name": "pk", "@fields": ["id"] } }
  ] } }
] } }"#;

#[test]
fn verify_runs_the_model_rules_and_an_error_finding_fails_it() {
    // Every run summarises the rules the bundled providers register; a model with no system
    // finds nothing.
    let p = Project::new("model-rules-clean");
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "{err}");
    assert!(
        err.contains("cargo meta verify — model rules: 8 rule(s) from 3 provider(s)."),
        "{err}"
    );
    assert!(!err.contains("ERR_API"), "{err}");

    // An API no app provides is an error, reported at the API and failing the run.
    let p = Project::new("model-rules");
    std::fs::write(p.0.join("metaobjects/meta.shop.json"), SYSTEMS_MODEL).unwrap();
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(1), "{err}");
    assert!(
        err.contains("  ERR_API_NO_PROVIDER [shop::ShopApi]: api.operational \"shop::ShopApi\" has no provider: no app names it in @provides. Add it to the @provides of the app that serves it."),
        "{err}"
    );
    assert!(
        err.contains("cargo meta verify — model rules: 1 error(s)."),
        "{err}"
    );

    // `--codegen` is the generated-code gate alone: the model rules do not run.
    let r = p.run(&["meta", "verify", "--codegen"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "{err}");
    assert!(!err.contains("model rules"), "{err}");
}

#[test]
fn verify_advises_an_absent_requirement_ledger_and_a_setting_turns_it_off() {
    // The default model has a writable entity and no requirement: advised, exit 0.
    let p = Project::new("ledger-empty");
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "a warning never fails: {err}");
    assert!(
        err.contains("WARN_REQUIREMENT_LEDGER_EMPTY: 1 writable entity and no requirement of the project's own"),
        "{err}"
    );

    // `verify.requirements.missing: off` silences it.
    std::fs::write(
        p.0.join(".metaobjects/config.json"),
        r#"{ "schema_version": 1, "verify": { "requirements": { "missing": "off" } } }"#,
    )
    .unwrap();
    let r = p.run(&["meta", "verify"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "{err}");
    assert!(!err.contains("WARN_REQUIREMENT_LEDGER_EMPTY"), "{err}");

    // `error` is not a value: the config is refused.
    std::fs::write(
        p.0.join(".metaobjects/config.json"),
        r#"{ "schema_version": 1, "verify": { "requirements": { "missing": "error" } } }"#,
    )
    .unwrap();
    assert_ne!(p.run(&["meta", "verify"]).status.code(), Some(0));
}

/// The default model, with one more field name to change what is generated, and one
/// requirement at `level` when there is one.
fn levelled_model(level: Option<u8>, field: &str) -> String {
    let requirement = level.map_or(String::new(), |l| {
        format!(
            r#", {{ "requirement.functional": {{ "name": "Shop", "@level": {l}, "@status": "planned",
                 "@statement": "Customers buy from the shop.",
                 "@counterexample": "A customer cannot place an order." }} }}"#
        )
    });
    format!(
        r#"{{ "metadata.root": {{ "package": "shop", "children": [
          {{ "object.entity": {{ "name": "Order", "children": [
            {{ "source.rdb": {{ "@table": "orders" }} }},
            {{ "field.long": {{ "name": "id" }} }},
            {{ "identity.primary": {{ "name": "pk", "@fields": ["id"] }} }},
            {{ "field.string": {{ "name": "{field}" }} }}
          ] }} }},
          {{ "object.entity": {{ "name": "Customer", "children": [
            {{ "source.rdb": {{ "@table": "customers" }} }},
            {{ "field.long": {{ "name": "id" }} }},
            {{ "identity.primary": {{ "name": "pk", "@fields": ["id"] }} }}
          ] }} }}{requirement}
        ] }} }}"#
    )
}

fn requirement_settings(p: &Project, requirements: &str) {
    p.write(
        ".metaobjects/config.json",
        &format!(r#"{{ "schema_version": 1, "verify": {{ "requirements": {requirements} }} }}"#),
    );
}

/// Every file of the project with its time and bytes.
fn snapshot(p: &Project) -> std::collections::BTreeMap<PathBuf, (std::time::SystemTime, Vec<u8>)> {
    let mut out = std::collections::BTreeMap::new();
    let mut dirs = vec![p.0.clone()];
    while let Some(dir) = dirs.pop() {
        for e in std::fs::read_dir(dir).unwrap() {
            let path = e.unwrap().path();
            if path.is_dir() {
                dirs.push(path);
            } else {
                let time = path.metadata().unwrap().modified().unwrap();
                let bytes = std::fs::read(&path).unwrap();
                out.insert(path, (time, bytes));
            }
        }
    }
    out
}

#[test]
fn a_requirement_setting_stops_gen_and_every_file_stays_as_it_was() {
    let p = Project::new("requirement-settings");
    requirement_settings(&p, r#"{ "levels": "required" }"#);
    p.write(
        "metaobjects/meta.shop.json",
        &levelled_model(Some(1), "title"),
    );
    ok(&p.run(&["meta", "gen"]));

    p.write(
        "metaobjects/meta.shop.json",
        &levelled_model(Some(2), "reference"),
    );
    let before = snapshot(&p);
    for args in [
        &["meta", "gen"][..],
        &["meta", "gen", "Customer"],
        &["meta", "gen", "--force"],
    ] {
        let r = p.run(args);
        let err = text(&r.stderr);
        assert_eq!(r.status.code(), Some(1), "{args:?}: {err}");
        assert!(
            err.contains("  ERR_REQUIREMENT_NO_LEVEL_ONE [Shop]: is level 2 and has no parent."),
            "{err}"
        );
        assert!(
            err.contains("cargo meta gen — requirements: 1 error(s), no file was written."),
            "{err}"
        );
        assert_eq!(before, snapshot(&p), "{args:?}");
    }

    // Nothing is stuck: the repaired model generates, the changed entity included.
    p.write(
        "metaobjects/meta.shop.json",
        &levelled_model(Some(1), "reference"),
    );
    ok(&p.run(&["meta", "gen"]));
    assert!(p.generated().values().any(|t| t.contains("reference")));
}

#[test]
fn gen_asks_about_requirements_only_when_one_of_its_settings_is_on() {
    let p = Project::new("requirement-settings-off");
    p.write(
        "metaobjects/meta.shop.json",
        &levelled_model(Some(2), "title"),
    );
    for off in [
        r#"{}"#,
        r#"{ "levels": "optional" }"#,
        r#"{ "answered": [] }"#,
    ] {
        requirement_settings(&p, off);
        let r = p.run(&["meta", "gen", "--force"]);
        ok(&r);
        assert!(!text(&r.stderr).contains("ERR_REQUIREMENT"), "{off}");
    }
    // No test can have run on code that is not generated yet.
    p.write(
        "metaobjects/meta.shop.json",
        &levelled_model(Some(1), "title"),
    );
    requirement_settings(&p, r#"{ "levels": "required", "verified": "required" }"#);
    ok(&p.run(&["meta", "gen", "--force"]));

    for (key, value) in [
        ("levels", r#""yes""#),
        ("levelOne", "-1"),
        ("answered", r#"[""]"#),
    ] {
        requirement_settings(&p, &format!(r#"{{ "{key}": {value} }}"#));
        let r = p.run(&["meta", "gen"]);
        assert_ne!(r.status.code(), Some(0), "{key}");
        let err = text(&r.stderr);
        assert!(err.contains(&format!("verify.requirements.{key}")), "{err}");
    }
}

#[test]
fn a_listed_package_fails_gen_and_verify_when_no_requirement_loaded_at_all() {
    let p = Project::new("requirement-answered");
    p.write("metaobjects/meta.shop.json", &levelled_model(None, "title"));
    ok(&p.run(&["meta", "gen"]));
    ok(&p.run(&["meta", "verify"]));

    requirement_settings(&p, r#"{ "answered": ["acme::defaults"] }"#);
    for args in [
        &["meta", "gen"][..],
        &["meta", "verify"],
        &["meta", "verify", "--codegen"],
        &["meta", "verify", "--templates"],
    ] {
        let r = p.run(args);
        let err = text(&r.stderr);
        assert_eq!(r.status.code(), Some(1), "{args:?}: {err}");
        assert!(
            err.contains(
                "  ERR_REQUIREMENT_UNANSWERED: verify.requirements.answered lists package 'acme::defaults'"
            ),
            "{args:?}: {err}"
        );
    }
}

#[test]
fn verify_requirement_results_and_generated_requirement_tests_run_with_cargo_test() {
    let p = Project::new("req-results");
    p.write(
        "metaobjects/meta.shop.yaml",
        r#"metadata:
  package: acme::shop
  children:
    - object.entity:
        name: Order
        children:
          - field.uuid: { name: id }
          - identity.primary: { name: pk, fields: [id] }
    - requirement.functional:
        name: Passes
        level: 4
        status: live
        statement: A passing requirement.
        counterexample: A passing requirement fails.
        implementedBy: [Order]
    - requirement.functional:
        name: Fails
        level: 4
        status: live
        statement: A failing requirement.
        counterexample: "GET /orders/{id} answers {} to another tenant."
        implementedBy: [Order]
    - requirement.functional:
        name: Unrun
        level: 4
        status: live
        statement: An unrun requirement.
        counterexample: Never executed.
        implementedBy: [Order]
    - requirement.functional:
        name: Later
        level: 4
        status: planned
        statement: Planned later.
        counterexample: Built early.
"#,
    );
    p.write(
        "metaobjects.config.json",
        r#"{ "generators": ["requirement-tests"] }"#,
    );
    ok(&p.run(&["meta", "gen"]));

    // Confirm generated crate builds and executes with real `cargo test`, emitting exact witnessKey names.
    let gen_crate = p.0.join("generated/meta_requirement_tests/Cargo.toml");
    assert!(
        gen_crate.is_file(),
        "generated requirement tests crate missing"
    );
    let cargo_out = std::process::Command::new("cargo")
        .args(["test", "--manifest-path"])
        .arg(&gen_crate)
        .env("CARGO_TARGET_DIR", p.0.join("target"))
        .args(["--", "--list"])
        .output()
        .expect("run cargo test --list");
    let list_stdout = text(&cargo_out.stdout);
    assert!(
        cargo_out.status.success(),
        "cargo test --list failed:\n{}",
        text(&cargo_out.stderr)
    );
    assert!(
        list_stdout.contains("req_acme_shop_Passes__object_entity: test"),
        "{list_stdout}"
    );
    assert!(
        list_stdout.contains("req_acme_shop_Fails__object_entity: test"),
        "{list_stdout}"
    );
    assert!(
        list_stdout.contains("req_acme_shop_Later: test"),
        "{list_stdout}"
    );

    // Without results: "verified: not measured", exit 0.
    let r0 = p.run(&["meta", "verify"]);
    let err0 = text(&r0.stderr);
    assert_eq!(r0.status.code(), Some(0), "{err0}");
    assert!(
        err0.contains("3 live: 3 linked, verified: not measured"),
        "{err0}"
    );

    // Feed JUnit XML matching witnessKey names (as cargo-nextest / cargo2junit emits).
    let junit = p.0.join("results.xml");
    std::fs::write(
        &junit,
        r#"<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="acme_shop_requirements">
    <testcase name="req_acme_shop_Passes__object_entity"/>
    <testcase name="req_acme_shop_Fails__object_entity"><failure message="boom">panicked</failure></testcase>
    <testcase name="req_acme_shop_Later"><skipped message="planned - not built yet"/></testcase>
  </testsuite>
</testsuites>"#,
    )
    .unwrap();

    // Default: warns, exit 0.
    let r1 = p.run(&["meta", "verify", "--requirement-results", "results.xml"]);
    let err1 = text(&r1.stderr);
    assert_eq!(r1.status.code(), Some(0), "{err1}");
    assert!(
        err1.contains("3 live: 3 linked, 1 verified, 2 not verified (1 failed, 1 not in results)"),
        "{err1}"
    );
    assert!(
        err1.contains("WARN_REQUIREMENT_LIVE_NOT_VERIFIED [Fails]:"),
        "{err1}"
    );
    assert!(
        err1.contains("WARN_REQUIREMENT_LIVE_NOT_VERIFIED [Unrun]:"),
        "{err1}"
    );
    assert!(!err1.contains("[Passes]"), "{err1}");
    assert!(!err1.contains("[Later]"), "{err1}");

    // --require-verified: errors, exit 1.
    let r2 = p.run(&[
        "meta",
        "verify",
        "--requirement-results",
        "results.xml",
        "--require-verified",
    ]);
    let err2 = text(&r2.stderr);
    assert_eq!(r2.status.code(), Some(1), "{err2}");
    assert!(
        err2.contains("cargo meta verify — requirements: 2 error(s)."),
        "{err2}"
    );

    // Naming another gate does not drop the requirement gate the flags ask for.
    for gate in ["--codegen", "--templates", "--deps"] {
        let r = p.run(&[
            "meta",
            "verify",
            gate,
            "--requirement-results",
            "results.xml",
            "--require-verified",
        ]);
        let err = text(&r.stderr);
        assert_eq!(r.status.code(), Some(1), "{gate}: {err}");
        assert!(
            err.contains("cargo meta verify — requirements: 2 error(s)."),
            "{gate}: {err}"
        );
    }

    // Missing and non-JUnit files error naming the file.
    let r_miss = p.run(&["meta", "verify", "--requirement-results", "no-such.xml"]);
    let err_miss = text(&r_miss.stderr);
    assert_eq!(r_miss.status.code(), Some(1), "{err_miss}");
    assert!(
        err_miss.contains("no-such.xml") && err_miss.contains("does not exist"),
        "{err_miss}"
    );

    p.write("bad.xml", "<report><row/></report>");
    let r_bad = p.run(&["meta", "verify", "--requirement-results", "bad.xml"]);
    let err_bad = text(&r_bad.stderr);
    assert_eq!(r_bad.status.code(), Some(1), "{err_bad}");
    assert!(
        err_bad.contains("bad.xml") && err_bad.contains("not valid JUnit XML"),
        "{err_bad}"
    );

    // Config `verify.requirements.verified: required` fails with no results file.
    p.write(
        ".metaobjects/config.json",
        r#"{ "schema_version": 1, "verify": { "requirements": { "verified": "required" } } }"#,
    );
    let r_cfg = p.run(&["meta", "verify"]);
    let err_cfg = text(&r_cfg.stderr);
    assert_eq!(r_cfg.status.code(), Some(1), "{err_cfg}");
    assert!(
        err_cfg.contains("WARN_REQUIREMENT_LIVE_NOT_VERIFIED [Passes]:"),
        "{err_cfg}"
    );
    assert!(
        err_cfg.contains("no test results file was supplied"),
        "{err_cfg}"
    );

    // Narrowing `verify` to --codegen, --templates or --deps still honours strictness from
    // config (`verify.requirements.verified: required`), `META_REQUIRE_VERIFIED=1`, and
    // `META_REQUIRE_IMPLEMENTERS=1`.
    for gate in ["--codegen", "--templates", "--deps"] {
        let r = p.run(&["meta", "verify", gate]);
        let err = text(&r.stderr);
        assert_eq!(r.status.code(), Some(1), "config on {gate}: {err}");
        assert!(
            err.contains("no test results file was supplied"),
            "config on {gate}: {err}"
        );
    }

    p.write(".metaobjects/config.json", r#"{ "schema_version": 1 }"#);
    for gate in ["--codegen", "--templates", "--deps"] {
        let r = p.run_env(&["meta", "verify", gate], &[("META_REQUIRE_VERIFIED", "1")]);
        let err = text(&r.stderr);
        assert_eq!(
            r.status.code(),
            Some(1),
            "META_REQUIRE_VERIFIED on {gate}: {err}"
        );
        assert!(
            err.contains("no test results file was supplied"),
            "META_REQUIRE_VERIFIED on {gate}: {err}"
        );
    }

    // Add a live functional requirement with no implementer and test META_REQUIRE_IMPLEMENTERS=1.
    p.write(
        "metaobjects/meta.unimpl.yaml",
        r#"metadata:
  package: acme::shop
  children:
    - requirement.functional:
        name: Unimplemented
        level: 4
        status: live
        statement: Not yet implemented.
        counterexample: Nothing implements it.
"#,
    );
    ok(&p.run(&["meta", "gen"]));
    for gate in ["--codegen", "--templates", "--deps"] {
        let r = p.run_env(
            &["meta", "verify", gate],
            &[("META_REQUIRE_IMPLEMENTERS", "1")],
        );
        let err = text(&r.stderr);
        assert_eq!(
            r.status.code(),
            Some(1),
            "META_REQUIRE_IMPLEMENTERS on {gate}: {err}"
        );
        assert!(
            err.contains("WARN_REQUIREMENT_NOTHING_IMPLEMENTS [Unimplemented]:"),
            "META_REQUIRE_IMPLEMENTERS on {gate}: {err}"
        );
    }
}

#[test]
fn a_project_owned_witness_proves_a_requirement_from_real_junit_output() {
    let p = Project::new("req-witness");
    p.write(
        "metaobjects/meta.shop.yaml",
        r#"metadata:
  package: acme::shop
  children:
    - object.entity:
        name: Order
        children:
          - field.uuid: { name: id }
          - identity.primary: { name: pk, fields: [id] }
    - requirement.functional:
        name: Passes
        level: 4
        status: live
        statement: A passing requirement.
        counterexample: A passing requirement fails.
        implementedBy: [Order]
"#,
    );
    p.write(
        "metaobjects.config.json",
        r#"{ "generators": [ { "name": "requirement-tests", "options": { "witness": {
  "type": "shop_witnesses::Witnesses", "path": "../../witnesses", "crate": "shop-witnesses"
} } } ] }"#,
    );
    p.write(
        "witnesses/Cargo.toml",
        r#"[package]
name = "shop-witnesses"
version = "0.1.0"
edition = "2021"
publish = false

[dependencies]
meta_requirement_tests = { path = "../generated/meta_requirement_tests" }
"#,
    );
    p.write(
        "witnesses/src/lib.rs",
        r#"#[derive(Default)]
pub struct Witnesses;

impl meta_requirement_tests::RequirementWitnesses for Witnesses {
    #[allow(non_snake_case)]
    fn req_acme_shop_Passes__object_entity(&self) {}
}
"#,
    );
    ok(&p.run(&["meta", "gen"]));

    let tests = std::process::Command::new("cargo")
        .args(["test", "--manifest-path"])
        .arg(p.0.join("generated/meta_requirement_tests/Cargo.toml"))
        .args(["--test", "acme_shop_requirements"])
        .args(["--", "-Z", "unstable-options", "--format", "junit"])
        .env("RUSTC_BOOTSTRAP", "1")
        .env("CARGO_TARGET_DIR", p.0.join("target"))
        .output()
        .expect("run cargo test");
    assert!(
        tests.status.success(),
        "cargo test failed:\n{}\n{}",
        text(&tests.stdout),
        text(&tests.stderr)
    );
    p.write("results.xml", &text(&tests.stdout));

    let r = p.run(&[
        "meta",
        "verify",
        "--requirement-results",
        "results.xml",
        "--require-verified",
    ]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "{err}");
    assert!(err.contains("1 live: 1 linked, 1 verified"), "{err}");
}

#[test]
fn verify_advises_unguarded_routes_when_transport_is_wired_and_guard_is_absent() {
    // No `service-routes` in the list: silent even with no `api.guard`.
    let p = Project::new("routes-unguarded");
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    assert_eq!(r.status.code(), Some(0), "{}", text(&r.stderr));
    assert!(
        !text(&r.stderr).contains("WARN_ROUTES_UNGUARDED"),
        "{}",
        text(&r.stderr)
    );

    // Wire `service-routes` with no `api.guard`: advisory warning, exit 0.
    p.write(
        "metaobjects.config.json",
        r#"{ "generators": ["entity", "rules-names", "contract-types", "repository", "service", "service-routes"] }"#,
    );
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "a warning never fails: {err}");
    assert!(err.contains("WARN_ROUTES_UNGUARDED:"), "{err}");

    // `--codegen` alone runs only the generated-code gate.
    let r = p.run(&["meta", "verify", "--codegen"]);
    assert_eq!(r.status.code(), Some(0), "{}", text(&r.stderr));
    assert!(
        !text(&r.stderr).contains("WARN_ROUTES_UNGUARDED"),
        "{}",
        text(&r.stderr)
    );

    // Explicit `api.guard: "open"` silences the advisory.
    p.write(
        ".metaobjects/config.json",
        r#"{ "schema_version": 1, "api": { "guard": "open" } }"#,
    );
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    assert_eq!(r.status.code(), Some(0), "{}", text(&r.stderr));
    assert!(
        !text(&r.stderr).contains("WARN_ROUTES_UNGUARDED"),
        "{}",
        text(&r.stderr)
    );

    // `api.guard: "required"` silences the advisory too.
    p.write(
        ".metaobjects/config.json",
        r#"{ "schema_version": 1, "api": { "guard": "required" } }"#,
    );
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    assert_eq!(r.status.code(), Some(0), "{}", text(&r.stderr));
    assert!(
        !text(&r.stderr).contains("WARN_ROUTES_UNGUARDED"),
        "{}",
        text(&r.stderr)
    );
}

/// A prompt over a payload value object, replying with a typed answer in xml.
fn prompt_model(required_tags: &str) -> String {
    format!(
        r#"{{ "metadata.root": {{ "package": "acme::support", "children": [
  {{ "object.value": {{ "name": "SupportRequest", "children": [
    {{ "field.string": {{ "name": "question" }} }}
  ] }} }},
  {{ "object.value": {{ "name": "SupportAnswer", "children": [
    {{ "field.string": {{ "name": "text" }} }}
  ] }} }},
  {{ "template.prompt": {{ "name": "AnswerPrompt",
    "@payloadRef": "acme::support::SupportRequest",
    "@textRef": "support/answer",
    "@responseRef": "acme::support::SupportAnswer",
    "@responseFormat": "xml",
    "@requiredTags": {required_tags} }} }}
] }} }}"#
    )
}

const ANSWER_BODY: &str =
    "Answer {{question}} inside <SupportAnswer><text>..</text></SupportAnswer>\n";

fn template_project(tag: &str, required_tags: &str) -> Project {
    let p = Project::new(tag);
    std::fs::write(
        p.0.join("metaobjects/meta.shop.json"),
        prompt_model(required_tags),
    )
    .unwrap();
    std::fs::create_dir_all(p.0.join("prompts/support")).unwrap();
    std::fs::write(p.0.join("prompts/support/answer.mustache"), ANSWER_BODY).unwrap();
    p
}

#[test]
fn verify_templates_passes_a_clean_project_and_needs_no_gen() {
    let p = template_project("tpl-clean", r#"["SupportAnswer", "text"]"#);
    let r = p.run(&["meta", "verify", "--templates"]);
    let out = ok(&r);
    assert!(out.contains("1 template(s) clean."), "{out}");
    assert!(!text(&r.stderr).contains("warning"), "{}", text(&r.stderr));
}

#[test]
fn verify_templates_fails_on_drift_and_names_the_file_and_line() {
    let p = template_project("tpl-drift", r#"["SupportAnswer"]"#);
    std::fs::write(
        p.0.join("prompts/support/answer.mustache"),
        "Intro\nAnswer {{qustion}} <SupportAnswer>x</SupportAnswer>\n",
    )
    .unwrap();
    let r = p.run(&["meta", "verify", "--templates"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(1), "{err}");
    assert!(
        err.contains("[AnswerPrompt] (prompt) ERR_VAR_NOT_ON_PAYLOAD: qustion (prompts/support/answer.mustache:2)"),
        "{err}"
    );
    assert!(
        err.contains("1 drift error(s) across 1 template(s)."),
        "{err}"
    );

    // A body that is not there is an error too, and --prompts points the gate elsewhere.
    std::fs::remove_file(p.0.join("prompts/support/answer.mustache")).unwrap();
    let r = p.run(&["meta", "verify", "--templates"]);
    assert_eq!(r.status.code(), Some(1));
    assert!(
        text(&r.stderr).contains("ERR_PARTIAL_UNRESOLVED"),
        "{}",
        text(&r.stderr)
    );
    std::fs::create_dir_all(p.0.join("bodies/support")).unwrap();
    std::fs::write(p.0.join("bodies/support/answer.mustache"), ANSWER_BODY).unwrap();
    ok(&p.run(&["meta", "verify", "--templates", "--prompts", "bodies"]));
}

#[test]
fn verify_templates_prints_a_reply_warning_without_failing() {
    // `confidence` is neither the reply type nor one of its fields.
    let p = template_project("tpl-reply", r#"["SupportAnswer", "text", "confidence"]"#);
    std::fs::write(
        p.0.join("prompts/support/answer.mustache"),
        "{{question}} <SupportAnswer><text>a</text></SupportAnswer> <confidence>1</confidence>",
    )
    .unwrap();
    let r = p.run(&["meta", "verify", "--templates"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "{err}");
    assert!(
        err.contains("[AnswerPrompt] (reply) ERR_RESPONSE_TAG_UNDECLARED: confidence"),
        "{err}"
    );
    assert!(text(&r.stdout).contains("1 template(s) clean (1 warning(s))."));
}

#[test]
fn a_bare_verify_runs_the_template_gate_beside_the_codegen_gate() {
    let p = template_project("tpl-bare", r#"["SupportAnswer"]"#);
    ok(&p.run(&["meta", "gen"]));
    ok(&p.run(&["meta", "verify"]));
    std::fs::write(p.0.join("prompts/support/answer.mustache"), "{{nope}}").unwrap();
    let r = p.run(&["meta", "verify"]);
    assert_eq!(r.status.code(), Some(1));
    assert!(text(&r.stderr).contains("ERR_VAR_NOT_ON_PAYLOAD: nope"));
    // `--codegen` alone runs no template gate: the drift it reports is the render-helper generator's.
    let r = p.run(&["meta", "verify", "--codegen"]);
    assert_eq!(r.status.code(), Some(1));
    let err = text(&r.stderr);
    assert!(
        err.contains("render-helper drift: template \"AnswerPrompt\""),
        "{err}"
    );
    assert!(!err.contains("drift error(s) across"), "{err}");
}

#[test]
fn verify_strict_rejects_the_unregistered_attribute_the_corpus_pins() {
    // fixtures/verify-strict-conformance/unregistered-attr: a field carries an attribute no
    // provider declares. The loader's code is the corpus's; the Rust port loads strictly on
    // `--strict` (the other ports' `verify` is strict by default, `--lax` opting out), so the
    // two halves of the expectation are `--strict` and the bare command.
    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/verify-strict-conformance/unregistered-attr");
    let expected: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(fixture.join("expected.json")).unwrap())
            .unwrap();
    let p = Project::new("strict");
    std::fs::copy(
        fixture.join("input/meta.users.json"),
        p.0.join("metaobjects/meta.shop.json"),
    )
    .unwrap();
    ok(&p.run(&["meta", "gen"]));
    let strict = p.run(&["meta", "verify", "--templates", "--strict"]);
    assert_eq!(
        strict.status.success(),
        !expected["strict"]["exitNonZero"].as_bool().unwrap()
    );
    let code = expected["strict"]["errorCode"].as_str().unwrap();
    assert!(
        text(&strict.stderr).contains(code),
        "{}",
        text(&strict.stderr)
    );
    let lax = p.run(&["meta", "verify"]);
    assert_eq!(
        lax.status.success(),
        expected["lax"]["exitZero"].as_bool().unwrap(),
        "{}",
        text(&lax.stderr)
    );
    proof::prove("verify-strict-conformance/unregistered-attr");
}

#[test]
fn verify_advises_credential_by_view_without_failing() {
    let model = r#"{ "metadata.root": { "package": "shop", "children": [
      { "object.entity": { "name": "Account", "children": [
        { "source.rdb": { "@table": "accounts" } },
        { "field.long": { "name": "id" } },
        { "field.string": { "name": "passwordHash", "children": [ { "view.password": {} } ] } },
        { "field.string": { "name": "apiKey", "@secret": true } },
        { "identity.primary": { "name": "pk", "@fields": ["id"] } }
      ] } },
      { "object.value": { "name": "Grant", "children": [
        { "field.string": { "name": "code", "children": [ { "view.password": {} } ] } }
      ] } }
    ] } }"#;
    let p = Project::new("credential-by-view");
    std::fs::write(p.0.join("metaobjects/meta.shop.json"), model).unwrap();
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "a warning never fails: {err}");
    assert!(
        err.contains(
            "WARN_CREDENTIAL_BY_VIEW [shop::Account.passwordHash]: field \"passwordHash\" uses view.password without @secret: true."
        ),
        "{err}"
    );
    assert!(
        err.contains("in the model file and re-run `cargo meta verify`"),
        "{err}"
    );
    assert!(!err.contains("meta upgrade"), "{err}");
    assert!(!err.contains("apiKey"), "{err}");
    assert!(
        err.contains(
            "WARN_CREDENTIAL_BY_VIEW [shop::Grant.code]: field \"code\" of value object \"Grant\" uses view.password, but its value IS sent: a value object goes into an answer whole, and view.password only masks the form input. Move the secret to the entity, as a field of its own, and mark it @secret: true."
        ),
        "{err}"
    );
}

#[test]
fn verify_model_rule_warnings_replace_upgrade_hint() {
    let model = r#"{ "metadata.root": { "package": "shop", "children": [
      { "object.entity": { "name": "Account", "children": [
        { "source.rdb": { "@table": "accounts" } },
        { "field.long": { "name": "id" } },
        { "field.string": { "name": "legacyPin", "children": [ { "view.password": {} } ] } },
        { "field.timestamp": { "name": "createdAt", "@default": "now()" } },
        { "identity.primary": { "name": "pk", "@fields": ["id"] } }
      ] } }
    ] } }"#;
    let p = Project::new("model-rule-hint");
    std::fs::write(p.0.join("metaobjects/meta.shop.json"), model).unwrap();
    ok(&p.run(&["meta", "gen"]));
    let r = p.run(&["meta", "verify"]);
    let err = text(&r.stderr);
    assert_eq!(r.status.code(), Some(0), "a warning never fails: {err}");

    let default_warns: Vec<&str> = err
        .lines()
        .filter(|l| l.contains("WARN_DEFAULT_IS_EXPRESSION ["))
        .collect();
    let cred_warns: Vec<&str> = err
        .lines()
        .filter(|l| l.contains("WARN_CREDENTIAL_BY_VIEW ["))
        .collect();

    assert_eq!(default_warns.len(), 1, "{err}");
    assert_eq!(cred_warns.len(), 1, "{err}");
    assert!(
        default_warns[0].contains("in the model file and re-run `cargo meta verify`"),
        "{err}"
    );
    assert!(
        cred_warns[0].contains("in the model file and re-run `cargo meta verify`"),
        "{err}"
    );
    assert!(!err.contains("meta upgrade"), "{err}");
}
