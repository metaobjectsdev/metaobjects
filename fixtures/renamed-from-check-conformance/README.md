# `verify` renames conformance corpus

`@renamedFrom` records the old value of a name (ADR-0076). `meta migrate` applies the entries for
relational names: schemas, tables, views and columns. Every other place an old name is used keeps
it, and every port's `verify` says so with the checks pinned here. They are advisories: none of
them ever fails a build. `meta migrate` prints the same messages.

TypeScript is the reference: `server/typescript/packages/cli/src/lib/renames-check.ts`. A port
reads that file before it writes its own check, and its test suite runs this corpus. The entries
themselves are validated by the loader, pinned by `fixtures/conformance/` (`renamed-from-*`,
`error-renamed-from-*`).

## The checks

| Code | When |
|---|---|
| `WARN_RENAMED_FROM_NOT_APPLIED` | An entry for an attribute marked as a name that no MetaObjects tool renames: every key but `name`, a field's `column` and a source's `table` and `view`. One per entry, at the item's address, or its owner's when the item has no name of its own (a source). |
| `WARN_RENAMED_FROM_STORED_JSON` | A field whose old name is a key in stored data. That is a field reached through a `field.object`, or a `field.map` with `@objectRef`, that is kept in one column of a writable table; and every field of an object with a `source.document` or `source.search`. A member of a `flattened` object is a column of its own, which `meta migrate` renames, so only what is stored inside such a member counts. One per renamed field, listing each place once, in model order. |
| `WARN_RENAMED_FROM_PERMISSION` | A permission name the model derives (`<package>.<operation>`, `<package>.<Entity>.<transition>`) that a rename changed: of the operation, its API, the transition or the entity. Not reported when `@permission` or `@public` is declared, or for a transition that derives no command (`rules.lifecycle.commands`). Under `api.guard: required`, also each renamed object with a relational source, once, with `<verb>` standing for its five derived permissions. |

The codes are reported in that order. The order is not part of the contract; the text is.

## Fixture format

Each case is a directory:

- `input/` holds one or more metadata documents.
- `options.json` is optional. It holds the `rules` and `api` blocks of `.metaobjects/config.json`
  as a project writes them, and `providers`, a list of named test providers. The one name is
  `example-marked-name`: a project's own `source.topic`, whose `@topic` is marked as a name with
  the form `topic`. Each port writes it in its own language, with the provider interface its
  users have.
- `expected.json` holds `diagnostics`, each with `severity`, `code`, `path` and `message`.

A runner loads `input/` strict, asserts a clean load, runs the check, and compares the
diagnostics as a multiset, message text included. It also asserts that the table below and the
directories on disk name the same cases.

`expected.json` is written by `bun scripts/write-requirement-corpus-expected.ts renames` and
reviewed by hand.

## Cases

| Case | What it pins |
|---|---|
| `relational-names-only` | A renamed entity, table, field and column: `meta migrate` renames all of them, so there is nothing to report. |
| `provider-marked-name` | An attribute a project's own provider marked as a name. |
| `provider-marked-name-several-old` | Two old names in one entry, one of them quoted because it holds a dot. |
| `collection-name` | `@collectionName`, which MetaObjects marks itself. |
| `stored-json-key` | A renamed field of a value object kept in an object column, an array column and a map column, with an explicit schema and an explicit column. Two value objects hold each other, so the walk must stop. A value object that is stored nowhere reports nothing. |
| `stored-json-flattened` | A member of a flattened object is a column and is not reported; a field of the object that member holds is. |
| `stored-json-inherited` | A column declared on an abstract base is listed once per table that has it; two old names. |
| `stored-document` | A field of an object kept in a document store. |
| `owner-renamed-keeps-key` | A renamed value object: its fields keep their names, so stored keys are unchanged. |
| `permission-names-moved` | A renamed operation, a renamed transition, and an unchanged transition of a renamed entity in another package. |
| `permission-names-moved-guard-required` | The same model with `api.guard: required`: also the entity's derived create, read, update and delete permissions. |
| `permission-names-no-derived-commands` | The same model with `rules.lifecycle.commands: none`: the transitions ask for no permission. |
| `permission-names-declared` | The same model with every `@permission` declared: the names did not change. |
