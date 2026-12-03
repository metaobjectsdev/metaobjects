- **`cargo meta verify --deps` checks the declared dependencies** (FR-023), as `meta deps check`,
  `metaobjects verify --deps`, `dotnet meta verify --deps` and the Java and Kotlin
  `-Dmeta.verify.mode=deps` do. For each declared dependency it reads the publisher's
  `metaobjects.pkg.json`, hashes the artifact beside it and compares it with
  `.metaobjects/deps.lock.json`: `current`, `drifted`, or `unresolved` when it cannot compare (a
  missing path, a bad manifest, an artifact the manifest does not describe, no lock entry). A
  `drifted` or `unresolved` dependency exits 1 with `ERR_DEPENDENCY_UPSTREAM_DRIFT`; an unreadable
  config or lock, or a `--project` that is not a project, exits 2. It is opt-in, never part of a bare `verify`, and resolves the `path`
  transport only, reporting any other dependency `unresolved` and naming the Node `meta deps
  check`. Before, `--deps` exited 2. Rust now runs the check arm of
  `fixtures/dependency-conformance/` (all 11 cases), through the new
  `metaobjects::dependency_check` module; `metaobjects::dependencies` gains `validate_manifest`
  and `MANIFEST_FILE`.
