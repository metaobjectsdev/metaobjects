#!/usr/bin/env node
// Tests for scripts/lib/rust-release.mjs — whether a release publishes the Rust crates, in
// what order, and the version edit that puts them on the shared line.
//
//   node scripts/test-rust-release.mjs
//
// The oracles are the release rules in docs/RELEASING.md (publish what changed; a change to
// expected-registry.json publishes every registry) and crates.io's own: a crate publishes
// after its dependencies, and a version once taken is taken.

import {
  isRustProductPath, newestRustTag, rustPublishDecision, rustPublishOrder, bumpRustManifest, candidateRustManifest,
  assertCargoPublishTarget, assertCargoPublishOutput, cargoIndexVar,
  crateVersionTaken, EXPECTED_REGISTRY,
} from "./lib/rust-release.mjs";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

// What the crates ship.
check(isRustProductPath("server/rust/metaobjects/src/loader.rs"), "a crate's source is shipped");
check(isRustProductPath("server/rust/metaobjects/data/library/iam/meta.iam.yaml"), "a crate's embedded data is shipped");
check(isRustProductPath("server/rust/metaobjects-codegen/build.rs"), "a build script is shipped");
check(isRustProductPath("server/rust/metaobjects-cli/Cargo.toml"), "a crate manifest is shipped");
check(isRustProductPath("server/rust/Cargo.toml"), "the workspace manifest is shipped (it sets every crate's version)");
check(isRustProductPath("server/rust/Cargo.lock"), "the lockfile is shipped (the binary is built from it)");
check(!isRustProductPath("server/rust/metaobjects-codegen/tests/compile.rs"), "a crate's tests are not shipped");
check(!isRustProductPath("server/rust/metaobjects/examples/load_bench.rs"), "a crate's examples are not shipped");
check(!isRustProductPath("server/rust/metaobjects/baselines/load.json"), "benchmark baselines are not shipped");
check(!isRustProductPath("server/rust/rustfmt.toml"), "a workspace file other than the manifest and lock is not shipped");
check(!isRustProductPath("server/rustacean/src/x.rs"), "a sibling directory that merely starts with the name is not the workspace");
check(!isRustProductPath("docs/ports/rust.md"), "the port's docs are not shipped");

// The newest tag.
check(newestRustTag([]) === null, "no tag: the crates never shipped");
check(newestRustTag(["v1.3.0", "python-v1.3.0"]) === null, "other ports' tags are not the crates'");
check(newestRustTag(["rust-v1.3.0", "rust-v1.10.0", "rust-v1.9.2"]) === "rust-v1.10.0", "versions compare as numbers, not text");
check(newestRustTag(["rust-v1.3.0-rc.2", "rust-v1.3.0"]) === "rust-v1.3.0", "a final release is newer than its candidates");
check(newestRustTag(["rust-v1.3.0-rc.2", "rust-v1.3.0-rc.10"]) === "rust-v1.3.0-rc.10", "candidates compare by number");
check(newestRustTag(["rust-vnext", "rust-v1.3.0"]) === "rust-v1.3.0", "a tag that is not a version is ignored");

// Whether the cut publishes.
const decide = (lastTag, changedPaths, mode) => rustPublishDecision({ lastTag, changedPaths, mode });
check(decide(null, []).publish, "never published: the first cut publishes, changed or not");
check(!decide("rust-v1.3.0", ["docs/ports/rust.md", "server/rust/metaobjects/tests/x.rs"]).publish,
  "only docs and tests changed: the crates sit the release out");
check(decide("rust-v1.3.0", ["server/rust/metaobjects-render/src/render.rs"]).publish, "a shipped file changed: publish");
check(decide("rust-v1.3.0", [EXPECTED_REGISTRY]).publish, "expected-registry.json changed: every registry publishes");
check(decide("rust-v1.3.0", ["server/rust/metaobjects/src/a.rs"]).reason.includes("server/rust/metaobjects/src/a.rs"),
  "the reason names the file that changed");
check(decide("rust-v1.3.0", []).reason.includes("rust-v1.3.0"), "a skip names the tag it compared against");
check(decide(null, [], "skip").publish === false, "--crates=skip overrides a first publish");
check(decide("rust-v1.3.0", [], "publish").publish, "--crates=publish overrides an unchanged tree");
check(throws(() => decide(null, [], "maybe")), "an unknown --crates mode is refused, not read as auto");

// The publish order, from what `cargo metadata --no-deps` prints.
const pkg = (name, deps, extra = {}) => ({
  id: `path+file:///ws/${name}#${name}@1.3.0`, name,
  dependencies: deps.map(([n, kind]) => ({ name: n, kind: kind ?? null })), ...extra,
});
const meta = (packages) => ({ packages, workspace_members: packages.map((p) => p.id) });
const workspace = meta([
  pkg("metaobjects-cli", [["metaobjects"], ["metaobjects-codegen"], ["clap"]]),
  pkg("metaobjects-codegen", [["metaobjects"], ["metaobjects-render"], ["serde"]]),
  pkg("metaobjects-render", [["mustache-ng"], ["serde_json"]]),
  pkg("metaobjects", [["serde_json"], ["indexmap"]]),
]);
check(JSON.stringify(rustPublishOrder(workspace))
  === JSON.stringify(["metaobjects", "metaobjects-render", "metaobjects-codegen", "metaobjects-cli"]),
  "each crate after the crates it depends on, ties by name");
check(JSON.stringify(rustPublishOrder(meta([pkg("b", []), pkg("a", [["b", "dev"]])]))) === JSON.stringify(["a", "b"]),
  "a dev-dependency does not order anything");
check(JSON.stringify(rustPublishOrder(meta([pkg("a", []), pkg("x", [], { publish: [] })]))) === JSON.stringify(["a"]),
  "a crate marked publish = false is left out");
check(JSON.stringify(rustPublishOrder(meta([pkg("a", [["b", "build"]]), pkg("b", [])]))) === JSON.stringify(["b", "a"]),
  "a build-dependency orders like a normal one");
check(throws(() => rustPublishOrder(meta([pkg("a", [["b"]]), pkg("b", [["a"]])]))), "a cycle is refused");

// The version edit.
const root = `[workspace]
members = ["metaobjects"]

[workspace.package]
version = "1.2.0"
edition = "2024"

[workspace.dependencies]
serde = { version = "1.0" }
`;
const bumpedRoot = bumpRustManifest(root, "1.3.0");
check(bumpedRoot.includes('[workspace.package]\nversion = "1.3.0"'), "the workspace version moves");
check(bumpedRoot.includes('serde = { version = "1.0" }'), "a registry dependency's requirement does not");
check(bumpedRoot.replace('version = "1.3.0"', 'version = "1.2.0"') === root, "nothing else changes");
const member = `[package]
name = "metaobjects-cli"
version.workspace = true

[dependencies]
metaobjects = { path = "../metaobjects", version = "1.2.0" }
metaobjects-codegen = { path = "../metaobjects-codegen", version = "1.2.0" }
clap = { version = "4.5", features = ["derive"] }
`;
const bumpedMember = bumpRustManifest(member, "1.3.0-rc.1");
check(bumpedMember.includes('metaobjects = { path = "../metaobjects", version = "1.3.0-rc.1" }')
  && bumpedMember.includes('metaobjects-codegen = { path = "../metaobjects-codegen", version = "1.3.0-rc.1" }'),
  "each sibling crate's requirement moves");
check(bumpedMember.includes('clap = { version = "4.5", features = ["derive"] }'), "a registry dependency is left alone");
check(bumpedMember.includes("version.workspace = true"), "an inherited version stays inherited");
check(bumpRustManifest('metaobjects = { path = "../metaobjects", version = "=1.2.0" }\n', "1.3.0")
  === 'metaobjects = { path = "../metaobjects", version = "=1.3.0" }\n', "an exact sibling requirement stays exact");

// A candidate manifest for a private registry: siblings resolve from it, nothing else changes.
const cand = candidateRustManifest(member, "1.3.0-rc.6", "mo-prerelease");
check(cand.includes('metaobjects = { path = "../metaobjects", version = "1.3.0-rc.6", registry = "mo-prerelease" }')
  && cand.includes('metaobjects-codegen = { path = "../metaobjects-codegen", version = "1.3.0-rc.6", registry = "mo-prerelease" }'),
  "a candidate names the private registry on each sibling dependency");
check(cand.includes('clap = { version = "4.5", features = ["derive"] }'), "a candidate leaves a crates.io dependency on crates.io");
check(candidateRustManifest(cand, "1.3.0-rc.6", "mo-prerelease") === cand, "the registry key is not added twice");
check(candidateRustManifest(root, "1.3.0-rc.6", "mo-prerelease").includes('version = "1.3.0-rc.6"'), "the workspace version moves");

// The publish-target gate: a crates.io-bound invocation is refused; the private one passes.
const REG = "mo-prerelease";
const IDX = "sparse+https://registry.example/api/packages/owner/cargo/";
const goodEnv = { [cargoIndexVar(REG)]: IDX, PATH: "/usr/bin" };
const goodArgs = ["-p", "metaobjects", "--locked", "--registry", REG];
const target = (over = {}) => assertCargoPublishTarget({ args: goodArgs, env: goodEnv, registry: REG, expectedIndex: IDX, ...over });
check(cargoIndexVar(REG) === "CARGO_REGISTRIES_MO_PRERELEASE_INDEX", "the index variable cargo reads for a hyphenated registry name");
check(!throws(() => target()), "a publish naming the private registry and its index is allowed");
check(throws(() => target({ args: ["-p", "metaobjects", "--locked"] })), "no --registry would publish to crates.io: refused");
check(throws(() => target({ args: [...goodArgs, "--registry", "crates-io"] })), "a second --registry is refused");
check(throws(() => target({ args: ["--registry", "crates-io"] })), "--registry crates-io is refused");
check(throws(() => target({ args: [...goodArgs, "--index", "https://index.crates.io/"] })), "--index is refused");
check(throws(() => target({ args: [...goodArgs, "--token=abc"] })), "--token is refused");
check(throws(() => target({ env: { PATH: "/usr/bin" } })), "a registry with no index configured is refused");
check(throws(() => target({ env: { [cargoIndexVar(REG)]: "sparse+https://index.crates.io/" } })), "an index other than the configured one is refused");
check(throws(() => target({ env: { ...goodEnv, CARGO_REGISTRY_TOKEN: "x" } })), "a crates.io token in the environment is refused");
check(throws(() => target({ env: { ...goodEnv, CARGO_REGISTRY_DEFAULT: "crates-io" } })), "a redirected default registry is refused");
check(throws(() => target({ env: { [cargoIndexVar(REG)]: "sparse+https://index.crates.io/" }, expectedIndex: "sparse+https://index.crates.io/" })),
  "an expected index that is crates.io is refused");
const outOk = "   Uploaded metaobjects v1.3.0-rc.6 to registry `mo-prerelease`\n   Published metaobjects v1.3.0-rc.6 at registry `mo-prerelease`\n"
  + `note: name of alternative registry \`${IDX}\` set to \`mo_prerelease\`\n`;
const reported = (output, published = true) => assertCargoPublishOutput({ output, registry: REG, expectedIndex: IDX, published });
check(!throws(() => reported(outOk)), "cargo reporting the private registry throughout is accepted");
check(throws(() => reported("   Published metaobjects v1.3.0-rc.6 at registry `crates-io`\n")), "a publish reported at crates-io is refused");
check(throws(() => reported(outOk + "   Uploaded x v1 to registry `crates-io`\n")), "one upload to another registry among good ones is refused");
check(throws(() => reported("note: name of alternative registry `sparse+https://index.crates.io/` set to `x`\n", false)), "a different index address is refused");
check(throws(() => reported("   Packaged 3 files\n")), "a real publish that never confirms the private registry is refused");
check(!throws(() => reported("   Uploading metaobjects v1.3.0-rc.6 (path)\nwarning: aborting upload due to dry run\n", false)), "a dry run's output, which names no target, is accepted");

// What crates.io answers.
check(crateVersionTaken({ versions: [{ num: "1.3.0" }, { num: "1.2.0" }] }, "1.3.0"), "a published version is taken");
check(!crateVersionTaken({ versions: [{ num: "1.3.0-rc.1" }] }, "1.3.0"), "a candidate does not take the final number");
check(!crateVersionTaken({}, "1.3.0"), "an answer with no versions takes nothing");

if (fails) { console.error(`\n${fails} failing`); process.exit(1); }
console.log("\nall rust-release checks pass");
