# api-contract-conformance / guarded / row-check

Gates the row check on routes for one record
([ADR-0073](../../../../spec/decisions/ADR-0073-row-ownership.md)): the policy is asked once with no
row, the row is read, and the same policy is asked again with it, so one person may act on one
record and be refused another.

**Generated lane only, by design**, like the corpus above it. It sits in a directory of its own
because its project file switches `api.rowCheck` on, which the ports that do not have it refuse.

## Config

`.metaobjects/config.json` sets `"api": { "guard": "required", "rowCheck": "on" }` and
`"unknownFields": "drop"`, the parent corpus's `naming` and `wire` settings, and `tenancy` with
`acme::files::Org` as the tenant, so the scenarios can tell a row a filter hides from a row the
policy refuses.

## The model

`meta.json`, package `acme::files`:

- **`Org`** (`orgs`): the tenant. The policy has no limit for it.
- **`Note`** (`notes`): `author`, `title`, and a lifecycle on `status` with one transition, `file`
  (`draft` to `filed`).
- **`NoteSummary`** (`object.projection`): a read-only item route.
- **`Folder`** (`folders`): owned by `Org`, with an `owner`.
- **`CardBase`** (abstract) and **`CardExtended`** (`cards` table + `v_card_extended` replica view):
  an extended object whose `folderOwner` field is joined from `Folder.owner` through the view.
- **`Files`** (`api.operational`): `retitleNote`, a declared command that finds its note by key, at
  `PUT /api/notes/{id}/title`, and `retitleNotes`, one that takes a list of keys, at
  `POST /api/notes/titles`.

`seed.json` seeds two organisations. In organisation 1, `ann` wrote notes 1 and 5 and `ben` wrote 2
and 4; note 3 belongs to organisation 2. Folder 1 belongs to `ann` (card 1) and folder 2 to `ben`
(card 2).

## The hand-written pieces every lane implements

- **Actor.** From the request headers: `x-actor` is the actor's name (absent or empty: no actor),
  `x-tenant` the id of its organisation, `x-grants` a comma-separated list of the permission names it
  holds, where `*` holds every permission.
- **`tenantOf(actor)`.** The actor's organisation, or nothing.
- **Policy.** Refuses without an actor or the permission. Then a note is its author's: the `author`
  of the row and the `author` of the input must each equal the actor's name when present. For
  `CardExtended`, a card belongs to its folder's owner: whenever a row is given, `row.folderOwner`
  must be present and equal to the actor's name (so an update or delete that passed the base table
  row without joined fields would refuse the owner's own card). With no row and no input it answers
  from the permission alone.
- **`retitleNote` body.** Sets the title of the note with the given id, and checks nothing itself.
- **`retitleNotes` body.** Sets the title of every note in `ctx.rows`, and checks nothing itself.

## Scenarios

| File | Gates |
|---|---|
| `read.yaml` | `GET` of a permitted row and of a refused one |
| `update.yaml` | `PATCH` and `PUT`; a refused row is unchanged |
| `update-judges-row-and-change.yaml` | The policy sees the row before the change, and the change |
| `delete.yaml` | A refused row is still there afterwards |
| `create.yaml` | No row to ask about: the policy judges the validated input |
| `transition.yaml` | A transition of a refused row |
| `operation.yaml` | A keyed declared command: the row is asked about before the body runs |
| `projection.yaml` | A read-only projection's item route |
| `list.yaml` | A list is asked about once and never row by row |
| `missing-and-other-tenant.yaml` | A missing row and another tenant's row answer `404`, not `403` |
| `order.yaml` | Which answer wins when several apply |
| `object-without-a-limit.yaml` | A policy that ignores the row answers as before |
| `extended-object.yaml` | An extended object's row rule sees the joined `folderOwner` on read, update and delete |

## Port coverage

- **TypeScript**: wired (`api-contract-row-check.test.ts`: the generated service on Fastify and Hono,
  in both output layouts).
- **C#, Java, Kotlin, Python, Rust**: not yet. Each refuses to generate data access while the setting
  is on, and tests that refusal beside its own generators.
