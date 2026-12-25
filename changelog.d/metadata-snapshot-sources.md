- **`meta metadata-snapshot` says which file each declaration came from (Node `meta`, ADR-0071).** A
  new optional `sources` block lists the project's own metadata files, each with its path, a hash and
  the full names of what it declares or changes, and the metadata packages the project publishes. A
  tool that reads the snapshots of many applications can then tell a shared file from an unrelated
  thing with the same name. A path starts at the project or at the top of its repository; for any
  other file only its name is written. `--repository <name>` adds your name for the repository, and
  `--repository-root <dir>` gives its top where there is no `.git`; a name without a known top is
  refused. The path of a dependency in the
  `dependencies` block follows the same rule and has a new `from` key, so a full local path typed
  there is no longer sent. A snapshot without the block stays valid. See
  `docs/features/metadata-snapshot-format.md`.

  Upgrading from a 1.4.0 release candidate: the `dependencies` block is no longer the lock file word
  for word: a dependency found by path has a `from`, and the lock file's strict parser refuses that.
