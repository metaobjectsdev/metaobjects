- **Metadata dependencies (all ports): every unmarked local declaration in a dependency's package
  is refused before merge (`ERR_DEPENDENCY_PACKAGE_NOT_OWNED`).** A package supplied by a metadata
  dependency belongs to its publisher. A local top-level declaration in that package is now allowed
  only when it carries `overlay: true`; every other local declaration there — whether a new name or
  a same-name placeholder left behind after the publisher starts shipping its own package — is
  refused before merge in TypeScript, C#, Java/Kotlin, Python and Rust. The error message names the
  node, the file it is in, and the dependency, and states the ways out: delete the local
  declaration (or move it to a package you own), or mark it with `overlay: true` to amend the
  dependency's node. Running the check before merge guarantees that a stale placeholder beside a
  newly-added dependency fails with `ERR_DEPENDENCY_PACKAGE_NOT_OWNED` instead of merging silently
  or raising `ERR_MERGE_CONFLICT`.

  Upgrading: a project that previously redeclared a dependency's node locally without `overlay: true`
  will now fail to load with `ERR_DEPENDENCY_PACKAGE_NOT_OWNED` naming the file and the object. If
  the local file was a placeholder for an external system that now publishes its own package, delete
  the placeholder file (or move it to a package you own). If the local declaration was intended to
  amend the dependency's node, add `overlay: true` to that top-level declaration.
