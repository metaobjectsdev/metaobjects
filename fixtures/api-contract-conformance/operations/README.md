# api-contract-conformance / operations

Gates the routes a port's generators mount for **declared operations** (ADR-0066 §1): an
`operation.command` or `operation.query` under an `api.operational`, with its `binding.rest`, its
input and output, its `@permission` or `@public`, and its `@errors`. No lifecycle and no derived
CRUD: those are the `rules/` sub-corpus. This corpus is the part a port can serve with thin
operation shells over a body the project writes, before it has a full service layer.

**Generated lane only, by design.** What is under test is whether a port's generators mount the
operations. A hand-rolled reference server would answer every scenario by construction.

## The model

`meta.json`, package `acme::notes`:

- `Note` (table `notes`): `id` (increment key), `title` (`@required`, `@maxLength` 80),
  `pinned` (`@required`) and `editKey` (`@secret: true`).
- Value objects: `NoteCount` (`count`, `pinned`), `SearchInput` (`q`, `@required`, `@maxLength`
  40), `SearchHits` (`hits`), `PostMessageInput` (`to`, `@maxLength` 40, and `text`, `@maxLength`
  200, both `@required`), `MessageReceipt` (`to`, `length`), `RenameInput` (`noteId` extends
  `Note.id`, `title`), `NoteRef` (`noteId` extends `Note.id`), `PinNotesInput` (`noteIds`, an array
  that extends `Note.id`, `@required`) and `NoteDigest` (`id`, `title`, `length`).
- API `Notes`:

  | Operation | Kind | Route | Input | Output | Permission | Errors |
  |---|---|---|---|---|---|---|
  | `noteCount` | query | `GET /noteCount` (derived: no target, no binding) | none | `NoteCount` | `@public` | |
  | `searchNotes` | query | `GET /search/notes` (input from the query string) | `SearchInput` | `SearchHits` | `@public` | |
  | `postMessage` | command | `POST /messages` | `PostMessageInput` | `MessageReceipt` | `messages.post` | `recipient_unknown` |
  | `clearDrafts` | command | `DELETE /drafts` | none | none (204) | `@public` | |
  | `renameNote` | command | `PUT /notes/{id}/title` (keyed: `noteId` borrows the key) | `RenameInput` | `NoteDigest` | `notes.write` | `title_unchanged` |
  | `pinNotes` | command | `POST /notes/pinNotes` (not keyed: `noteIds` is a list of keys; derived path) | `PinNotesInput` | `NoteCount` | `notes.write` | |
  | `noteDigest` | query | `GET /notes/{id}/noteDigest` (keyed, derived path) | `NoteRef` | `NoteDigest` | `notes.read` | |
  | `noteRecord` | query | `GET /notes/{id}/noteRecord` (keyed, derived path) | `NoteRef` | `Note` | `notes.read` | |
  | `noteRecords` | query | `GET /note-records` | none | many `Note` | `@public` | |

Routes mount under `/api`. `seed.json` holds notes 1 to 3; note 1 is the only pinned one.

## The hand-written pieces every lane implements

These are the app's code, not the generator's, and every port's lane writes the same ones:

- **Actor.** From the request headers: `x-actor` is the actor's name (absent or empty: no actor),
  `x-grants` a comma-separated list of the permission names it holds.
- **Policy.** Allows a permission exactly when the actor holds it by name. No actor is refused.
- **`noteCount`.** `count` is the number of notes, `pinned` the number pinned.
- **`searchNotes`.** `hits` is the number of notes whose title contains `q`, ignoring case.
- **`postMessage`.** Refuse `recipient_unknown` when `to` is `nobody`; otherwise answer `to` and
  the length of `text`.
- **`clearDrafts`.** Does nothing.
- **`renameNote`.** A key that names no note is `not_found`. Refuse `title_unchanged` when the
  title is the note's own; otherwise store the new title and answer the note's digest.
- **`pinNotes`.** When any key names no note, the whole request is `not_found` and no note changes;
  otherwise pin every note the list names and answer the counts `noteCount` answers. A port whose
  generated service loads the rows has made the check before the body runs.
- **`noteDigest`.** A key that names no note is `not_found`; otherwise the note's `id`, `title` and
  the title's length.
- **`noteRecord`.** A key that names no note is `not_found`; otherwise the whole note, its `editKey`
  included.
- **`noteRecords`.** Every note, whole, by `id`.

## What is asserted

- The input is read before anything else: an undeclared key is `400 {"error": "unknown_fields"}`,
  and a missing `@required` member or a member over its `@maxLength` is `400 {"error":
  "validation"}` with every issue listed. A caller with no actor still learns its input is wrong.
- A keyed operation's borrowed input member is filled from the path.
- A command whose input borrows the key as an array is not keyed: it has the many-rows address of any
  command on the entity, and its body holds the list. An empty list acts on no rows, a key given
  twice counts once, and an element of the wrong type is `400 {"error": "validation"}`.
- A permission the policy refuses is `401 {"error": "unauthenticated"}` when no actor is present,
  and `403 {"error": "forbidden"}` when an actor lacks the permission; a `@public` operation needs
  no actor.
- A declared error is `409 {"error": "<code>"}`; a command with no output answers `204`.
- An operation that answers an entity leaves its credential out, alone or in a list: the bodies hand
  back `editKey` and no answer carries the key.

The corpus does not send a key that names no row to a caller without the permission. TypeScript
loads the row first and answers 404; the JVM, Python and C# shells have no service layer yet, so the
policy is asked first and answers 403 (see `docs/ports/java.md`, `docs/ports/python.md` and
`docs/ports/csharp.md`, "Declared operations").

## Port coverage

| Port | Lane |
|---|---|
| TypeScript | `server/typescript/packages/integration-tests/test/api-contract-operations.test.ts`: `service-routes` (Fastify) and `service-routes-hono`, both output layouts |
| Java | `server/java/integration-tests/.../api/OperationsGeneratedApiContractConformanceTest.java`: the `service` and `service-routes` output over an embedded Tomcat |
| Kotlin | `server/java/integration-tests-kotlin/.../api/operations/OperationsGeneratedApiContractConformanceTest.kt`: the same over an embedded Tomcat |
| Rust | `server/rust/metaobjects-codegen/tests/api_contract.rs`: the generated `service-routes` crate over SQLite, without `command-input-refused` and `query-input-from-query-string` (`SCENARIO_LEDGER` there says why) |
| Python | `server/python/tests/integration/test_api_contract_operations.py`: the `service` and `service-routes` output over FastAPI's `TestClient`, both output layouts |
| C# | `server/csharp/MetaObjects.IntegrationTests/Api/ApiContractOperationsConformanceTest.cs`: the `service` and `service-routes` output over Kestrel |
