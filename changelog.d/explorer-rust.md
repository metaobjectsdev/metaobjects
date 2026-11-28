- **Rust: the model explorer with no Node.** The Rust port builds the docs view from its loaded
  model (`metaobjects::docs_view::build`), byte for byte what TypeScript builds for every
  `fixtures/explorer-conformance/` case. A new opt-in `docs-site` generator writes
  `explorer.json`, the explorer app, `explorer-model.js` and `explorer-stamp.js` under
  `site/`. It reads prompt texts from the metadata directories, `templates/` and a `prompts`
  directory, and takes `subDir`, `title`, `stamp`, `verifyFile` and `routesFile` as options.
  Each node lists the files generated for it: this run's (the engine runs the site after every
  other generator) and the committed manifest's outside the run, so `cargo meta verify` renders
  what `gen` wrote. The site builder is engine, as in every port: `cargo meta eject docs-site`
  refuses, `gen --list` marks it `[package-only]`, and an owned theme in `codegen/docs-site/`
  replaces the shipped one. The app files are a canonical copy in the crate
  (`metaobjects-codegen/explorer-app/`, held to the root `explorer-app/` by the
  `explorer app copies` gate) and ship in the published package. The running application can serve
  the same view at `{apiPrefix}/_meta/docs`: `metaobjects::meta_endpoint::docs` builds it once and
  carries its ETag, and the host mounts it as it mounts `/_meta` (`meta_endpoint::meta_json`,
  new in Rust too).

  Rust codegen now also records which node each generated file came from, `{ "hash",
  "generatedBy", "sourceNode" }` in the hash manifest, held to the shared `provenance` vector in
  `fixtures/codegen-skip-conformance/manifests.json`. A file rendered for no single node, such as
  a shared `meta_*` crate's, keeps the plain hash. Upgrading: the next `cargo meta gen` rewrites
  the committed `.metaobjects/.gen-state/.hashes/` files once. Commit them; generated source
  files do not change.
