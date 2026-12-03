- **Rust: `cargo meta gen` publishes a shared model.** The opt-in `shared-model` generator writes
  `<name>.metaobjects.json` and `metaobjects.pkg.json`, the artifact and manifest a consumer's
  `meta deps sync` copies (FR-023), with the same options as the other ports (`name`, `include`,
  `exclude`, `requirements`, `files`, `version`; the version defaults to the nearest `Cargo.toml`
  or `package.json`). The selection, the closure check and both files come from the new
  `metaobjects::shared_model` engine, which runs all 15 cases of
  `fixtures/shared-model-conformance/` byte-identically. `cargo meta eject shared-model` copies the
  generator. `metamodelVersion` does not move.
