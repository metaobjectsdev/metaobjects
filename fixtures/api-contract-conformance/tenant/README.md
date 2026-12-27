# api-contract-conformance / tenant

Gates tenant scoping of the generated API
([ADR-0072](../../../spec/decisions/ADR-0072-tenant-scoping.md)): one database, many customers, and
no generated read or write that reaches another customer's row.

**Generated lane only, by design.** What is under test is whether a port's generators put the
tenant in every statement when `.metaobjects/config.json` sets `tenancy`. A hand-rolled reference
server would answer every scenario by construction.

## Config

`.metaobjects/config.json` sets, beside the parent corpus's `naming` and `wire` settings:

- `tenancy.tenant`: `acme::desk::Org`.
- `tenancy.shared`: `Region`, the same rows for every tenant, read-only through the API.
- `tenancy.sharedDefaults`: `Role`, whose rows have either an owner or none (a built-in row).
- `tenancy.ownedBy`: `ProjectLabel.orgId` and `MemberRole.orgId`, the plain owner fields of the two
  junctions.
- `api.unknownFields: drop`, so a body that names the owner shows that the value is ignored. Under
  the default, `reject`, the same body is a `400 unknown_fields`; that is a unit test of the
  generator, not a scenario here.

## The model

`meta.json`, package `acme::desk`. Every other object is owned, by its one required reference to
`Org`:

- **`Org`** (table `orgs`): the tenant entity.
- **`Project`** (`projects`): the plain owned entity. A lifecycle on `status` (`close`), an optional
  reference to the shared `Region`, M:N `labels` to `Label` through `ProjectLabel`, and a reporting
  dimension and measures.
- **`Task`** (`tasks`): a required reference to `Project`, for the reference check on write.
- **`Label`** and **`ProjectLabel`** (`labels`, `project_labels`): an M:N target and its junction.
- **`Member`** (`members`): a reference to `Role`, and M:N `extraRoles` to `Role` through
  **`MemberRole`** (`member_roles`).
- **`Document`** (`documents`, `@discriminator: "kind"`), **`Invoice`** and **`Memo`**: a
  single-table hierarchy.
- **`ProjectSummary`** (`object.projection`, view `v_project_summary`) and **`CategoryTotals`**
  (`object.report`, view `v_category_totals`). The report's view holds the owner as a leading
  dimension; its answer does not.
- **`Desk`** (`api.operational`): `renameProject`, a command keyed by the project's id,
  `renameProjects`, a command that takes a list of project keys (`POST /projects/names`), and
  `projectCount`, a query that reads the tenant from its context.

Routes mount under `/api`. `seed.json` seeds two tenants. Four of its rows are there to catch a term
that is missing: junction row 3 of `project_labels` is tenant 1's and names tenant 2's label, row 4
is tenant 2's and names tenant 1's project and label, `member_roles` links tenant 1's member to
tenant 2's role, and a project of each tenant matches the search `apollo`.

## The hand-written pieces every lane implements

- **Actor.** From the request headers: `x-actor` is the actor's name (absent or empty: no actor),
  `x-grants` a comma-separated list of the permission names the actor holds, `x-tenant` the id of
  the actor's tenant (absent or empty: the actor has none).
- **`tenantOf(actor)`.** The actor's tenant, or nothing.
- **Policy.** Allows a permission exactly when an actor is present and holds that exact name.
- **`renameProject` body.** Sets the name of the project whose id is `input.projectId`. Its
  statement names no tenant: the shell has already found the row by id and tenant.
- **`renameProjects` body.** Sets the name of every project in `ctx.rows`, and checks nothing itself.
- **`projectCount` body.** Counts the projects whose owner is the tenant in its context.

## What is asserted

| Request | Answer |
|---|---|
| another tenant's row, by id: read, `PATCH`, `PUT`, `DELETE`, a command | `404 {"error": "not_found"}`, the answer of an id that does not exist |
| a list, its total, a search, a traversal, a report | the caller's rows only |
| a body that names the owner | the value is ignored; the row belongs to the caller |
| a reference to another tenant's row | `409 constraint_violation` / `foreign_key`, the answer of a row that does not exist |
| no actor | `401 {"error": "unauthenticated"}` |
| an actor with no tenant | `403 {"error": "forbidden"}` |
| a write to a shared object, or `POST` on the tenant entity | `405 {"error": "method_not_allowed"}` |
| a write to a built-in row | `403 {"error": "forbidden"}` |

## Scenarios

| File | Gates |
|---|---|
| `defaults-create.yaml` | A customer adds its own role beside the built-in ones. It is always the caller's: no body makes a built-in row or another tenant's, and another tenant does not see it. |
| `defaults-read.yaml` | Built-in rows (no owner) and the caller's own rows are read together, by id, in a list, in its total and in a search; another tenant's are not. No filter of the caller's widens that. |
| `defaults-reference.yaml` | A reference to a shared-defaults object may name a built-in row or one of the caller's own, never another tenant's. |
| `defaults-traversal.yaml` | A traversal to a shared-defaults object holds built-in targets and the caller's own. The seed links the caller's member to another tenant's role: it does not show. |
| `defaults-write.yaml` | Only the caller's own rows change. A built-in row is visible, so writing it is 403; another tenant's is 404. Both stay as they were. |
| `junction-link.yaml` | A link needs both ends in the caller's tenant, on create and on update, whichever end is the other tenant's; the answer is the one a missing row gets. The owner is stamped, never taken from the body. |
| `junction-rows.yaml` | A junction between owned objects is owned too, by the plain field `tenancy.ownedBy` names: another tenant's junction rows are not read, changed or deleted. |
| `m2m-traversal.yaml` | A traversal keeps the junction rows and the targets to the caller's tenant. The seed holds a junction row of the caller's tenant that names another tenant's label, and another tenant's junction row that names the caller's project and label: neither shows. Another tenant's source id has no rows. |
| `no-actor.yaml` | A request with no actor is refused on every route of a tenant's rows, built-in ones included: 401, never an empty 200. A shared object has no tenant to ask for, so it is still read. |
| `no-tenant.yaml` | An actor whom `tenantOf` gives no tenant is refused on every route of a tenant's rows: 403, never an empty 200. A shared object is still read. |
| `operations.yaml` | A declared operation finds its target by id and tenant, and its hand-written body is given the caller's tenant. |
| `owned-create.yaml` | A new row belongs to the caller's tenant. The owner is not an input: a body that names another tenant is stored under the caller's own (this corpus sets `api.unknownFields: drop`, so the key is dropped, not refused). |
| `owned-delete.yaml` | A delete is keyed by id and tenant: another tenant's row is 404 and stays. |
| `owned-every-object.yaml` | Every owned object is kept to the caller's tenant, not only the ones the other scenarios look at closely: lists, reads and writes of tasks, labels, members and a second subtype. |
| `owned-list-or.yaml` | The tenant term stands outside the caller's `or`: no branch of it reaches another tenant's rows. |
| `owned-list.yaml` | A list holds the caller's rows only, whatever the caller filters, sorts or pages by. |
| `owned-read.yaml` | A row is read by its id and the caller's tenant: another tenant's row answers the same 404 as an id that does not exist. |
| `owned-search.yaml` | A search looks through the caller's rows only: `apollo` matches a row of each tenant. |
| `owned-total.yaml` | The total counts what the list would hold: the caller's rows under the caller's filter. |
| `owned-update-owner.yaml` | The owner never changes: a body that names another tenant does not move the row. |
| `owned-update.yaml` | PATCH and PUT are keyed by id and tenant: another tenant's row is 404 and stays as it was. |
| `projection.yaml` | A projection over an owned object is owned too: read by id and tenant, listed for the caller's tenant, and read-only. |
| `reference-on-write.yaml` | A reference to an owned object must name a row of the caller's tenant. Another tenant's id answers exactly what an id that does not exist answers, on create and on update. |
| `report.yaml` | A report over owned rows totals the caller's rows only. The owner is a column of its view, not of its answer. |
| `shared-object.yaml` | A shared object is the same for every tenant and is read-only through these routes: every write verb answers 405 before anything else is asked. |
| `tenant-entity.yaml` | The tenant entity is keyed by its own id: a caller reads, changes and lists its own tenant's row and no other. Creating a tenant is not a derived route. |
| `tph-base.yaml` | The base routes of a single-table hierarchy keep the caller's rows of every subtype. |
| `tph-subtype.yaml` | A subtype's routes carry the tenant beside the discriminator: neither another tenant's row nor another subtype's is found. |
| `transition.yaml` | A lifecycle command asks its permission first, then finds the row by id and tenant: another tenant's row is 404. |

## Port coverage

| Port | Lane |
|---|---|
| TypeScript | `server/typescript/packages/integration-tests/test/api-contract-tenant.test.ts`: the generated service on Fastify and on Hono, both output layouts, on Postgres. The flat routes have no lane: they refuse an owned object |
| C#, Java, Kotlin, Python, Rust | not yet: each port refuses to generate data access while `tenancy` is set, and builds its own scoping later |
