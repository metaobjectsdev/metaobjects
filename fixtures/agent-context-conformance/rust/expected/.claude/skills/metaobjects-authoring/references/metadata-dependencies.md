# Building on a metadata dependency

> Part of the `metaobjects-authoring` skill. Read it when the project declares `dependencies` in `.metaobjects/config.json`, or you extend or overlay a node from another package's snapshot.

**Extending and overlaying a metadata dependency's nodes is the expected way to
build on a shared model.** A project may declare `dependencies` in
`.metaobjects/config.json` and `meta deps sync` a publisher's metadata into a
committed snapshot — that snapshot loads BEFORE your own files, so a foreign
abstract resolves via `extends` and a foreign node re-opens via `overlay: true`
exactly like a local one. A dependency names one transport: `path` (a directory
relative to the directory holding `.metaobjects/`), `npm` (an installed npm
package, e.g. `{ "name": "acme-model", "npm": "@acme/model", "dir": "metaobjects" }`),
`python` (an installed Python package by its import name, e.g.
`{ "name": "acme-model", "python": "acme_model", "dir": "metaobjects" }`), `maven`
(`{ "name": "acme-model", "maven": "com.acme:acme-model", "version": "1.0.0" }`, a JAR in the
local Maven repository) or `nuget`
(`{ "name": "acme-model", "nuget": "Acme.Model", "version": "1.0.0" }`, a package in the NuGet
global packages folder). For
`npm`/`python`/`maven`/`nuget`, install or restore the package with the project's package manager first;
`meta deps sync` locates it, copies its shared model into the snapshot, and says
what to install when it is missing. Prefer the package transport over a `path` into
someone else's checkout when the publisher releases a package. Two rules are
specific to that boundary:

- **Say `overlay: true` on every amendment to a node you don't own.** A
  dependency owns its package: any local top-level declaration in that package
  without `overlay: true` is refused before merge
  (`ERR_DEPENDENCY_PACKAGE_NOT_OWNED`), and the flagged form also fails loudly
  (`ERR_OVERLAY_NO_TARGET`) when the target disappears upstream.
- **Any unmarked local top-level node declared into a dependency's package is
  refused before merge**, whether it introduces a new name or matches a node the
  dependency already exports (such as a local placeholder left behind beside the
  real dependency): `ERR_DEPENDENCY_PACKAGE_NOT_OWNED`, naming the object, the
  file it is in, the dependency, and the fix (delete the local declaration or
  move it to a package you own, or mark it with `overlay: true` to amend the
  dependency's node). A *local node in your own package* is unaffected — this
  refusal fires only for a package a dependency owns.

What fails when upstream changes (a node removed/renamed, a member's shape
changed) is the loader's existing errors, unchanged — see
`docs/features/metadata-dependencies.md` for the full table and what `meta deps
sync`/`verify --deps` check that the loader cannot.
