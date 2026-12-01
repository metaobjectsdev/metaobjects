- **Pre-release candidates publish the four Rust crates.** `bun run prerelease:publish --only rust`
  (alias `cargo`, and part of `--only all`) publishes `metaobjects`, `metaobjects-render`,
  `metaobjects-codegen` and `metaobjects-cli` to the private registry's Cargo index in dependency
  order, so the sibling-crate publish path is proven before the crates.io cut. Sibling dependencies
  are pinned to the private registry for the publish and restored afterwards. A Rust consumer adds
  the registry in `.cargo/config.toml` (see `docs/features/prerelease.md`, "Rust"); candidates
  before `1.3.0-rc.6` still pin a commit.
