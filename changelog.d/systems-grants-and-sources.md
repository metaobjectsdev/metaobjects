- **Grants and the resource on a source, in every port (ADR-0070, part 2).** A role now declares
  what it may do with `grant` children, registered by `metaobjects-systems-core` in TypeScript,
  C#, Java and Kotlin, Python and Rust. `grant.rdb` (`@schema`, `@access` of `owner`,
  `readWrite` or `read`, `@maintain`), `grant.keyValue` (`@keyPrefix`), `grant.objectStore`
  (`@prefix`), `grant.document` (`@collection`), `grant.search` (`@index`), `grant.queue` and
  `grant.stream` each name a resource of their own kind in `@resource`, with a required,
  closed `@access`. A grant on another system's resource is `ERR_GRANT_CROSSES_SYSTEM`, and one
  on a resource of another kind is `ERR_REF_WRONG_KIND`. `grant.api` names an API in `@api`,
  from any system, with optional `@operations` and `@credential`. A grant is unnamed, like a
  binding. `@runsAs`, which already named a `role.service`, must now name one of the app's own
  system: a role of another system is `ERR_RUNSAS_OTHER_SYSTEM`.
  `source.rdb` takes an optional `@resource` naming the `resource.rdb` it lives in, and two new
  source subtypes, `source.document` (`@resource`, `@collection`) and `source.search`
  (`@resource`, `@index`), place an object in a document store or a search index; no generator
  writes from them yet. Writability and `@role` are defined for `source.rdb` only: a document or
  search source is neither a writable nor a read-only relational source, so `meta migrate` plans
  no table for an object kept only in one, and the one-primary rule (`ERR_SOURCE_NO_PRIMARY`,
  `ERR_SOURCE_MULTIPLE_PRIMARY`) counts only the `source.rdb` children. A table with a search
  copy (`source.rdb` beside `source.search`) loads clean (`systems-rdb-with-search-copy`).
  Everything else that asks whether an object has a source asks the same of `source.rdb`, so an
  object whose only sources are document or search sources behaves as one with no source: its
  lifecycle is inert (`systems-document-only-lifecycle-inert`), its fields are not checked for
  column collisions, a search copy beside a SQL view does not make that view's shared columns a
  collision (`systems-sql-view-with-search-copy`), nor take a view projection off its read-only
  routes, a projection kept only in a document store or search index is a template
  `@payloadRef` or `@responseRef` shape (`systems-payload-ref-search-only-projection`), and the
  generators give such an entity the same output as a sourceless entity (the create and PATCH
  schemas and the filter and sort allowlists, no table and no routes). A grant is unnamed, so a role redeclared in a second file keeps the grants of
  both files; the Python loader used to fold them into one
  (`systems-role-grants-across-files`).
  Inside a system a name is used once per type: a `role.service` and a
  `role.user` both called `api` are now `ERR_DUPLICATE_NAME` in every port, where the loader
  used to merge the second into the first. A redeclaration of the same subtype still merges, an
  `overlay: true` node takes the overlay path as before (`systems-duplicate-name-overlay-in-system`),
  and a duplicate outside a system (two fields of one name) is still the field lint's
  `WARN_DUPLICATE_FIELD_NAME`. New conformance fixtures pin the grants and sources
  (`systems-grants-and-sources`), each refusal (`error-ref-unresolved-grant-resource`,
  `error-ref-wrong-kind-grant-rdb-on-queue`, `error-ref-wrong-kind-source-rdb-on-document`,
  `error-ref-wrong-kind-grant-stream-on-other-system-queue`, `error-grant-crosses-system`,
  `error-runsas-other-system`, `error-duplicate-name-in-system`), and a bare `@heldBy` name that
  an organization and a system share (`error-ref-ambiguous-heldby-bare-name`).
  `metamodelVersion` stays at `1.4`.

  Upgrading: a model whose `@runsAs` names a role outside the app's system no longer loads,
  nor does one that declares two children of one system with the same type and name but
  different subtypes; rename one of them. In Python, any unnamed nested node (a validator, view
  or `source.rdb`, for example) declared again in a second file is no longer folded into the
  first: both are kept, as TypeScript, C# and Rust already do. A `source.rdb` redeclared that
  way is a second primary source, so the load now stops with `ERR_SOURCE_MULTIPLE_PRIMARY`
  unless one of the two declares another `@role`. An unnamed nested node marked
  `overlay: true` has nothing to merge into and is now `ERR_OVERLAY_NO_TARGET`. Both match
  TypeScript and Rust.
