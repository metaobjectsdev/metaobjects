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
  Inside a system a name is used once per type: a `role.service` and a
  `role.user` both called `api` are now `ERR_DUPLICATE_NAME` in every port, where the loader
  used to merge the second into the first. A redeclaration of the same subtype still merges, and
  a duplicate outside a system (two fields of one name) is still the field lint's
  `WARN_DUPLICATE_FIELD_NAME`. New conformance fixtures pin the grants and sources
  (`systems-grants-and-sources`), each refusal (`error-ref-unresolved-grant-resource`,
  `error-ref-wrong-kind-grant-rdb-on-queue`, `error-ref-wrong-kind-source-rdb-on-document`,
  `error-ref-wrong-kind-grant-stream-on-other-system-queue`, `error-grant-crosses-system`,
  `error-runsas-other-system`, `error-duplicate-name-in-system`), and a bare `@heldBy` name that
  an organization and a system share (`error-ref-ambiguous-heldby-bare-name`).
  `metamodelVersion` stays at `1.4`.

  Upgrading: a model whose `@runsAs` names a role outside the app's system no longer loads,
  nor does one that declares two children of one system with the same type and name but
  different subtypes; rename one of them.
