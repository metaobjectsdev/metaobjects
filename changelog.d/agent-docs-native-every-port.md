- **`agent-docs` writes the agent files natively in C#, Java, Kotlin and Rust, with no Node.**
  `dotnet meta agent-docs`, `mvn metaobjects:agent-docs` (Java and Kotlin) and the new
  `cargo meta agent-docs` write `.metaobjects/AGENTS.md`, the `metaobjects-*` skills, the
  `.metaobjects/.agent-context.json` manifest and the root `AGENTS.md` / `CLAUDE.md` import, byte
  for byte what `meta agent-docs` and Python's `metaobjects agent-docs` write. Before, the C# and
  Maven commands printed "run `npx meta agent-docs`" and exited 1, and Rust had no command. Each
  copies one stack out of the built `agent-context-shipped/` tree it carries (C# and the Maven
  plugin embed it at build time; the Rust crate, like the Python wheel, keeps a committed copy
  that `scripts/sync-agent-context-shipped.sh` refreshes, renamed from
  `sync-python-agent-context.sh`, and the `gates` lane fails when either copy is stale). The
  flags are `--server`, `--client`, `--out` and `--no-wire-root`
  (`-Dmetaobjects.servers`/`clients`/`outputDirectory`/`wireRoot` on Maven); with none, the
  stack the last run recorded, else the port's own language. The re-run rules are the Node
  CLI's: an unchanged file is not rewritten, a hand-edited one gets `<file>.new`, an untouched
  orphan is pruned. The Maven goal stamps the npm-line version (`8.3.0` writes `v1.3.0` links
  and a `1.3.0` manifest), so the staleness check stays quiet after a native run. The `gen`
  and `verify` staleness nudge in C# and Java now names the port's own command. Every port's
  tests reproduce every `fixtures/agent-context-conformance/` stack, not only their own, so the
  corpus is a cross-port gate. The shipped C#, Java and Kotlin skill references now tell an
  agent to run the port's command instead of `npx meta agent-docs`; refresh the agent files to
  pick that up.
