- **`verify` advises a project that stores data and declares no requirement, in every port.**
  A project with at least one writable entity (a concrete entity with a writable source, declared
  or inherited) and no requirement of its own now gets one warning on every `verify` run:
  `WARN_REQUIREMENT_LEDGER_EMPTY`, from the requirement gate in TypeScript, Python, Java, Kotlin
  and C#, and from `cargo meta verify` in Rust. An empty ledger file (what `meta init` scaffolds),
  a library's ledger and a dependency's count as none; a library's or a dependency's entities do
  not count as the project's. It never changes the exit code, and `--require-implementers` does
  not raise it. Turn it off with `"verify": { "requirements": { "missing": "off" } }` in
  `.metaobjects/config.json` (`warn` is the default; any other value is refused when the config is
  read). This reverses the promise that a project with no requirements sees no change at all; the
  ruling is ADR-0057 Amendment 1. The requirement-check corpus adds four `ledger-empty-*` cases, and
  its `options.json` now takes the `verify` block.
