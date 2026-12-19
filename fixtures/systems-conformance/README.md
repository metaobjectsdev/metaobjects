# systems-conformance

Pins how the systems vocabulary of ADR-0070 reads across repositories: several companies'
systems and contracts, each repository loaded from its own root with only the dependencies it
declares, and every package reading the same whoever loads it. Every port's runner reads THESE
files; there is no per-port fixture.

One corpus today: [`quillhaven/`](quillhaven/README.md), the systems half of a fictional
parcel carrier's estate. Its estate half (locations, environments, deployments, provisions)
uses the delivery pack's vocabulary and lives with that pack, TypeScript only (ADR-0069).

## Shape

```
quillhaven/
├── README.md               the cast, and which scenario is where
├── repos/<repo>/           one directory per repository, as it is on disk
│   ├── metaobjects/meta.*.yaml
│   └── .metaobjects/
│       ├── config.json     its dependencies, by path
│       ├── deps.lock.json  what `meta deps sync` wrote (absent with no dependencies)
│       └── deps/<name>/<name>.metaobjects.json   the committed snapshot of each dependency
├── publish.json            what each repository publishes, and from which files
├── artifacts/              a published package no repository depends on yet (used by cases)
├── expected/
│   ├── <repo>.canonical.json        each repository loaded from its own root
│   └── packages/<package>.json      each package, one file, whoever loaded it
└── cases.json              one change to one repository, and what the load must do
```

A package's file name is its name with `::` written as `.` (`quillhaven.parcels.api.json`).

## The canonical form

Both expected forms are the **shared-document form** of the shared-model corpus
(`serializeSharedDocument` in TypeScript, and its twin in every port): a `metadata.root` with no
package, holding top-level nodes sorted by resolution key, each carrying its own `package`, every
reference written as its resolved key. `<repo>.canonical.json` holds every top-level node the
repository loads, its dependencies' included. `packages/<package>.json` holds the nodes of one
package. Sorting is what makes the first independent of the order a port loads its dependencies
and its own files in.

## The arms

A runner runs all five.

1. **Publish.** For each entry of `publish.json`, run the port's shared-model engine
   (`input.name` = `name`, `files` resolved under `repos/<repo>/`, `include`, `version`). The
   artifact must be byte-identical to `repos/<consumer>/.metaobjects/deps/<name>/<name>.metaobjects.json`
   in every repository whose `config.json` names that dependency, and that consumer's lock entry
   for it must be exactly: `version`; `metamodelVersion` = the port's own constant; `artifact`;
   `integrity` = `sha256-` and the artifact's hex digest; `packages` and `nodes` read off the
   artifact, sorted; `resolvedFrom.path` = the consumer's declared `path`. An entry no repository
   depends on must equal `artifacts/<name>.metaobjects.json`. Then load each artifact alone, as
   the only metadata file of an empty project: it loads, and serializes back to its own bytes.
   The three `…::api` entries are the contract packages; each publishes from its own file and
   needs nothing beside it, which is how two systems that call each other avoid importing each
   other.
2. **Reader.** Load each repository from its own root (its `config.json`, lock and snapshots,
   exactly as a project loads). It loads with no error and serializes to
   `expected/<repo>.canonical.json`.
3. **Packages.** Group each repository's top-level nodes by package and serialize each group.
   Every group equals `expected/packages/<package>.json`, from every root that loads the
   package, and every file under `expected/packages/` is produced by at least one root.
4. **Rules.** Each repository, loaded from its own root, raises no finding from the model rules
   `verify` runs (ADR-0070 Amendment 5), and no finding from the business-rules gate (ADR-0066)
   run under that repository's own settings: the `rules` and `verify` blocks of its
   `.metaobjects/config.json`. Quillhaven Parcels sets the strict ones
   (`rules.permissions.names: require`, `verify.lifecycle.unreachable: error`); the other
   repositories take the defaults. A port without the rule hook skips this arm and says so.
5. **Cases.** For each entry of `cases.json`: copy `repos/` to a scratch directory, apply
   `changes` in order to `repos/<repo>/`, load that repository from its own root, and assert by
   stage. A `"load"` case asserts `expectError` (the load fails with that code) or
   `expectCanonical` (it loads, and serializes to that corpus file, byte for byte). A `"verify"`
   case loads with no error, runs every registered model rule, and asserts `expectFindings`:
   every finding, in order, as `(severity, code, path)`, the path being the node's
   package-qualified dotted address (`fixtures/model-rules-conformance/`'s). A `"rules"` case
   does the same with the business-rules gate, under the repository's own settings as arm 4
   reads them. The message text is not the contract; the code is.

The publisher's `path` (`../<repo>/shared`) is never read: the arms load committed snapshots,
as a project does between syncs. The dependency corpus's check arm is not run here.

## Case schema

```jsonc
{ "cases": [ {
  "name": "…",                    // kebab-case, the contract
  "about": "…",                   // OPTIONAL prose
  "repo": "quillhaven-parcels",   // the repository loaded
  "stage": "load",                // which tool must raise it: "load" is every port's loader,
                                  // "verify" the model rules verify runs after a clean load,
                                  // "rules" the business-rules gate under the repo's settings
  "changes": [ … ],               // usually one; see below
  "expectError": "ERR_*",         // the code the case is about (a verify case: one of its findings), or
  "expectCanonical": "expected/<repo>.canonical.json",
  "expectFindings": [             // "verify" and "rules" only: every finding, in order
    { "severity": "error", "code": "ERR_*", "path": "pkg::System.app" }
  ],
  "knownGap": "…"                 // OPTIONAL: the design asks for this and main does not do it yet;
                                  // a runner skips the case and reports the reason
} ] }
```

A runner fails on a stage it does not know rather than skipping it. A port without the rule hook
skips the `"verify"` and `"rules"` cases and says so (every port has it today).

### Changes

Every change is relative to the repository. A `node` is the list of steps from the document
root (`metadata.children`) down to the node, each step one of:

- `type.subType:name` — the child with that key and `name`;
- `type.subType#n` — the n-th child (from 0) with that key, for the unnamed (a grant, a binding).

| `op` | Fields | Does |
|---|---|---|
| `set` | `file`, `node`, `attr`, `value` | sets the node's attribute (YAML authoring form: no `@`) |
| `unset` | `file`, `node`, `attr` | removes the attribute; it must be present |
| `addChild` | `file`, `node`, `child` | appends `child` (one `{ "type.subType": { … } }` entry) to the node's children |
| `removeNode` | `file`, `node` | removes the node |
| `deleteFile` | `file` | deletes the file |
| `addDependency` | `dependency` (`name`, `path`), `artifact` | appends the dependency to `config.json`, copies the corpus `artifact` to `.metaobjects/deps/<name>/<name>.metaobjects.json`, and adds its lock entry as the publish arm defines it (`version` `1.0.0`, keys sorted) |

A runner parses the YAML file, edits the document, and writes it back to the same path as JSON
text, which every YAML reader accepts.

## Which ports run it

- **TypeScript** — all five arms (`server/typescript/packages/cli/test/systems-conformance.test.ts`).
  `UPDATE_SYSTEMS_CONFORMANCE=1` rewrites the snapshots, locks, `artifacts/` and `expected/` from
  the engine instead of comparing; review that diff, because it is the contract.
- **C#** — the rules arm and the `"verify"` and `"rules"` cases
  (`server/csharp/MetaObjects.Conformance.Tests/SystemsRulesConformanceTests.cs`); the publish,
  reader and packages arms and the `"load"` cases are planned (F1-cs).
- **Java (Kotlin inherits)** — the rules arm and the `"verify"` and `"rules"` cases
  (`server/java/metadata/src/test/java/com/metaobjects/conformance/SystemsRulesConformanceTest.java`);
  the publish, reader and packages arms and the `"load"` cases are planned (F1-java).
- **Python** — the rules arm and the `"verify"` and `"rules"` cases
  (`server/python/tests/conformance/test_systems_rules_conformance.py`); the publish, reader and
  packages arms and the `"load"` cases are planned (F1-py).
- **Rust** — the rules arm and the `"verify"` and `"rules"` cases
  (`server/rust/metaobjects-codegen/tests/systems_rules_conformance.rs`); the publish, reader and
  packages arms and the `"load"` cases are planned (F1-rs).
