# Dependency metadata and shared models

> Part of the `metaobjects-codegen` skill. Read it when the project declares `dependencies`, or publishes metadata for another project to consume.

## A dependency's metadata is load-only by default — codegen excludes it

A project may declare `dependencies` in `.metaobjects/config.json` and `meta deps
sync` a publisher's metadata into a committed snapshot (TypeScript + Python,
Phase 1a). That snapshot's nodes load so your own model can resolve against them
(`extends`, `overlay: true`, plain FQN references) — but codegen (and `verify
--codegen`, and the requirements ledger's denominator) **excludes them by
default**. A node is "imported" when its metadata *package* is one a dependency
owns; an imported node is generated only when your own `scope.include` names that
package **literally** (`acme::common::**` or `acme::common::Address` name
`acme::common`; a bare `acme::**` or `**` do not — they match the package's nodes,
which is weaker than naming it). Naming the package in `scope.include` (and, if
you own its tables, `migrate.scope`) is how a consumer takes over a shared model —
the "I instantiate this metadata myself" case, no separate mode needed.

Running `meta gen <Name>` (or a Python `entities: [...]`) on a name that resolves
to nothing but excluded imports is refused by name (exit 2) rather than silently
generating nothing — the message names the dependency and the `scope.include` fix.

## Publishing a shared model: `sharedModelFile()`

The other side of the same feature: `@metaobjectsdev/codegen-ts` ships
`sharedModelFile({ name, include, exclude?, files?, version?, target? })`, a
generator a publisher wires to select a subset of its own metadata (by the same
scope-pattern grammar as `scope`) and emit it as one canonical-JSON artifact +
manifest — the thing a consumer's `meta deps sync` copies. It closure-checks the
selection (every reference from a selected node must resolve to another selected
node, or the build fails naming the pair) and re-loads the emitted artifact with
core providers only, so a Phase 1a export needing non-core vocabulary fails at
publish time. It is registered and shows up in `meta gen --list` like any other
generator, and `meta eject shared-model` copies a thin generator you own: which
source files may contribute, and where the published version comes from. The
artifact is a contract whose bytes a cross-port corpus pins and whose hash
consumers verify, so everything a consumer checks stays in the package, in the two
functions the copy calls (`buildSharedModel`, `renderSharedModelFiles`). Do not
replace those calls: an unmodified copy publishes the same bytes as the packaged
generator. To publish through a package, point its `target` inside the package
(an npm package's directory listed in `files`; a Python package's directory shipped
as package data), run `meta gen`, then release the package as usual; consumers
declare an `npm`, `python`, `maven` or `nuget` dependency on it. With no `version` option the
manifest takes the nearest `package.json` version, else a `pyproject.toml`
`[project]` version — pass `version` when neither is the package consumers install.
TypeScript, Python, Java, Kotlin, C# and Rust can *publish* with byte-identical output. Python
runs its `shared-model` generator through `metaobjects gen`. Rust runs its opt-in `shared-model`
generator through `cargo meta gen` (options `name`, `include`, `exclude`, `requirements`, `files`,
`version`; the version defaults to the nearest `Cargo.toml` `[package]` or `[workspace.package]`
version, else `package.json`; eject with `cargo meta eject shared-model`). The Java and Kotlin
`shared-model` generator runs through `mvn metaobjects:generate` (`SharedModelGenerator` /
`KotlinSharedModelGenerator`, args `name`, `include`, `exclude`, `files`, `version`; the version
defaults to the module `<version>`); the C# one is `new SharedModelGenerator { ModelName, Include,
Files, OutDir }` in `codegen/Generators.cs` through `dotnet meta gen` (version from the project
`<Version>`). Eject with `mvn metaobjects:eject -Dnames=shared-model -Dport=java|kotlin` or `dotnet
meta eject shared-model`. A JVM publisher ships the pair as the JAR's `metaobjects/` resources and a
C# publisher as the NuGet package's `metaobjects/` content; consumers declare
`{ "name": "x", "maven": "com.acme:model", "version": "1.0.0" }` or
`{ "name": "x", "nuget": "Acme.Model", "version": "1.0.0" }` (also `npm`/`python`/`path`).
TypeScript, Python, Java, Kotlin, C# and Rust *consume*. Node `meta deps sync`
remains the only writer of the lock and snapshot in every port.
Full detail: `docs/features/metadata-dependencies.md`.
