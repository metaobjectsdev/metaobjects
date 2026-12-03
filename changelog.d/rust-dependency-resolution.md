- **Rust resolves metadata dependencies** (FR-023), as the other ports do. `resolve_collection`
  now loads each declared dependency from its committed snapshot
  (`.metaobjects/deps/<name>/<artifact>`, under the id `dep:<name>/<artifact>`), in
  dependency-name order ahead of the project's own files, after verifying it against
  `.metaobjects/deps.lock.json`: no lock, a lock and a config that disagree, a missing snapshot
  or one whose hash differs is `ERR_DEPENDENCY_SNAPSHOT_STALE`, another metamodel major is
  `ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE`, and two dependencies exporting one node is
  `ERR_DEPENDENCY_NODE_COLLISION`. `Collection` gains `imported`, `in_scope`, `in_ledger` and
  `in_migrate_scope`; `cargo meta gen` generates nothing for what a dependency exports unless
  `scope.include` names its package, and refuses a new node declared into a dependency's package
  (`ERR_DEPENDENCY_PACKAGE_NOT_OWNED`). The new `metaobjects::scope` matcher reads
  `migrate.scope`, and `metaobjects::dependencies::requirement_ledger` answers which
  requirements are the project's own ledger. Rust now runs the resolution arm of
  `fixtures/dependency-conformance/` (all 36 cases, the 7 ledger cases included) and all 10
  `fixtures/scope-conformance/` cases. The check arm (`cargo meta verify --deps`) is not built
  yet. SHA-256 moves from `metaobjects_codegen::sha256` to `metaobjects::sha256`; the old path
  re-exports it.

  Upgrading: a Rust project that declares `dependencies` must now have the snapshot and lock
  `meta deps sync` writes, where before the declaration was read and ignored. `Collection` gains
  the public fields `resolved_dependencies`, `file_ids`, `imported_packages` and
  `imported_nodes` and one private field, so it can no longer be built with a struct literal;
  build it with `resolve_collection`.
