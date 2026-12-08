- **Eventing and batch APIs, what a resource carries and what an app provides, in every port
  (experimental).** Two API kinds join `api.operational`, registered in TypeScript, C#, Java
  and Kotlin, Python and Rust. An `api.eventing` holds `operation.event` children (`@outputRef`,
  the payload; `@key`, the field whose events stay in order), each with an optional `binding.messaging`
  (`@protocol` of `kafka`, `amqp`, `mqtt` or `sqs`). An `api.batch` holds `operation.export`
  (`@outputRef`, one row of the file; `@frequency` of `hourly`, `daily`, `weekly` or `monthly`;
  `@availableBy`, when the file is ready, in UTC) and `operation.import` (`@inputRef`,
  `@frequency`), each with an optional `binding.file`: `@transport` (`sftp` or `objectStore`),
  `@path`, `@fileName`, `@format` (`csv`, `jsonLines` or `parquet`), `@compression`,
  `@completion` and `@encryption`. The file conventions are pinned: `{date}` is the run's
  start date as `YYYY-MM-DD` and `{timestamp}` is `YYYYMMDDTHHMMSSZ`, both UTC, and are the only
  placeholders; a `marker` completion is an empty file named the data file's name plus `.done`;
  `csv` is RFC 4180 with a header row, an empty string always quoted so it differs from null, an
  object, map or array as its JSON text, and every other value in the REST wire contract's
  canonical form, whatever the project's `wire` setting. `@availableBy` is written `:MM` for an hourly file,
  `HH:MM` for daily, `Ddd HH:MM` for weekly and `D HH:MM` (day 1 to 28) for monthly; another form
  is `ERR_BAD_ATTR_VALUE` (`error-api-export-available-by-weekly-no-day`), and so is any other
  `@fileName` placeholder (`error-api-binding-file-unknown-placeholder`), and an event `@key` that
  is not a field of its `@outputRef` (`error-api-event-key-not-a-field`, rule D3). An event, export or
  import under an `api.operational`, or a command or query under the new kinds, is
  `ERR_CHILD_NOT_ALLOWED` (`error-api-event-under-operational`), and so is a `binding.rest` on
  them. In a system, `resource.stream` and `resource.queue` take `@carries` naming eventing APIs
  and `resource.objectStore` names batch APIs; a resource carrying the other kind is
  `ERR_REF_WRONG_KIND` (`error-ref-wrong-kind-carries-batch-on-stream`). `app.service` and
  `app.job` take `@provides` naming the APIs they host, and `app.job` takes `@extracts` naming
  the entity or projection it reads (`systems-api-eventing-batch`).
  Nothing is generated from the new kinds yet. The operation rules of ADR-0066 (claims,
  transitions, permissions, errors and routes) apply to an `api.operational` only, and every
  generator that reads operations reads only those and takes an operation's `binding.rest` by
  subtype, so a model gains no output from an eventing or batch API
  (`fixtures/codegen-noop/rules/with-delivery/`, held in every port's inert-codegen test).
  `metamodelVersion` stays at `1.4`.

  Upgrading: `operation.base` no longer declares attributes; a command and a query declare the
  same ones themselves, so a model loads as before. A project provider's own operation subtype no
  longer inherits `@inputRef`, `@outputRef`, `@objectRef`, `@permission`, `@public` or binding
  children from `operation.base`, and is not admitted under `api.operational`, which now takes
  `operation.command` and `operation.query` only; such a provider declares those attributes itself
  and places its subtype under its own API type. Permission names, transition claims, `verify`'s
  rules check and every generator that reads operations read those under `api.operational` only,
  so they do not read an operation under a provider's own API type; of the operation rules, the
  shape check O1 still applies to it. Java and Kotlin now refuse an attribute value
  outside its registered closed set (`ERR_BAD_ATTR_VALUE`, with the TypeScript message), as the
  other ports already did, so `binding.file @format: fixedWidth`
  (`error-api-binding-file-format-fixed-width`) and `operation.export @frequency: yearly`
  (`error-api-export-frequency-unknown`) fail there too; no shipped model or fixture needed a change. The `ERR_TRANSITION_NOT_ON_ENTITY` message in
  C#, Java and Kotlin, Python and Rust now reads as the TypeScript one does.
