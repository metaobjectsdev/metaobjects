- **Names that 1.4.0 adds to types you already had.** If your own provider declares one of the
  attributes below on the same type (or on a type in the same inheritance chain), loading stops
  with the ADR-0062 conflict error (`ERR_PROVIDER_ATTR_CONFLICT` or `ERR_PROVIDER_ATTR_SHADOW`).
  When the meaning is the same, remove your declaration; when it is not, rename yours.

  - Every type (common attribute): `@renamedFrom`.
  - `field.base` and every `field.*` subtype: `@secret`, `@dbDefault`.
  - `object.entity`: `@appendOnly`.
  - `object.value`: `@provided`.
  - `operation.command` and `transition.action`: `@confirm`, `@opens`.
  - `view.hotlink`: `@opens`.
  - `source.rdb`: `@resource`.
  - `layout.dataGrid`: `@textSortCase`.
  - `grant.rdb`, `grant.keyValue`, `grant.objectStore`, `grant.document`, `grant.search`, `grant.queue`, `grant.stream`: `@credential`.

  1.4.0 also adds new type families — `app`, `build`, `credential`, `grant`, `group.views`,
  `organization`, `place`, `resource`, `role`, `system`, plus new `api` (`api.batch`,
  `api.eventing`), `binding` (`binding.file`, `binding.messaging`), `operation` (`operation.event`,
  `operation.export`, `operation.import`) and `source` (`source.document`, `source.search`)
  subtypes — which affects projects that registered a custom type of the same name.

  Upgrading: when an upgrade to 1.4.0 stops at registry composition with `"cannot declare it again
  (ADR-0062)"` naming a MetaObjects provider, remove your duplicate declaration if you want the
  built-in attribute (keeping any extra checks your provider runs) or rename yours if it means
  something else.
