# metaobjects-cli

`cargo meta`: MetaObjects for Rust. Install it and run it inside a project:

- `cargo meta init` scaffolds a project and its generator list.
- `cargo meta gen` generates the crates from the model.
- `cargo meta verify` fails when the generated crates drift from the model.
- `cargo meta eject` copies a generator into the project to own it.
- `cargo meta agent-docs --end-of-turn-check on` makes Claude Code check as the agent finishes.

```bash
cargo install metaobjects-cli
cargo meta init
cargo meta gen
cargo meta verify
cargo meta eject
cargo meta agent-docs --end-of-turn-check on
```

The package is `metaobjects-cli` because the crates.io name `cargo-meta` belongs to another
crate; the binary it installs is `cargo-meta`, so the command is still `cargo meta`.

The end-of-turn check is off until you switch it on. It is a `Stop` hook in
`.claude/settings.json` that runs `cargo meta agent-check`, which runs
`cargo meta verify --codegen` when the model or a generated file changed.

`metaobjects.config.json` lists the generators a project runs. The reference migration
helper is the Node `meta` command (`meta migrate`); a native migration tool is equally good.

- Documentation: <https://metaobjects.dev>
- Source and the Rust port's page: <https://github.com/metaobjectsdev/metaobjects> (`docs/ports/rust.md`)
- License: Apache-2.0
