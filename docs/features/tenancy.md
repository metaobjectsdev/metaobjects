# Tenant scoping: keeping each customer's rows apart

One application often serves several customers (tenants) from one database. The `tenancy` setting
makes the generated TypeScript service keep them apart: every generated read and write of a
tenant's rows carries the tenant, taken from the signed-in actor. A project that does not set it
gets exactly the output it had before.

**TypeScript only for now.** The other ports read the setting and refuse to generate data access
while it is set, so no port emits unscoped routes for a project that asked for scoped ones
([below](#other-languages)). The design is
[ADR-0072](../../spec/decisions/ADR-0072-tenant-scoping.md).

## The setting

It lives in `.metaobjects/config.json`:

```json
{
  "tenancy": {
    "tenant": "acme::Organisation",
    "shared": ["acme::Country"],
    "sharedDefaults": ["acme::Role"],
    "ownedBy": { "acme::Transfer": "fromOrganisationId" }
  }
}
```

| Key | Says |
|---|---|
| `tenant` | Required. The entity that is the boundary between customers. It needs a primary key of one field. |
| `shared` | Objects every tenant reads and no tenant writes, such as a list of countries. |
| `sharedDefaults` | Objects that hold built-in rows everyone sees plus rows one tenant added, such as roles. |
| `ownedBy` | The field that carries the tenant, for an object where the model alone does not settle it. |

Objects are named in full (`acme::Country`). An unknown key, or a name that is no object in the
model, is an error.

Which tenant an entity belongs to is **not** listed. It is already in the model: an entity with one
required reference to the tenant entity is tenant-owned.

```yaml
- object.entity:
    name: Estate
    children:
      - source.rdb: { table: estates }
      - field.long: { name: id }
      - field.long: { name: organisationId, required: true }
      - field.string: { name: name, required: true, filterable: true }
      - identity.primary: { name: pk, fields: [id], generation: increment }
      - identity.reference: { name: organisation, fields: [organisationId], references: Organisation }
```

## What each object becomes

Each generator that writes data access classifies every object it is asked to emit. Inherited
fields and references count.

| Class | When |
|---|---|
| Tenant | It is the entity `tenant` names. |
| Owned | It has exactly one reference to the tenant entity, on one required field. With two or more, `ownedBy` names the owning field. |
| Shared | It is listed in `shared`. |
| Shared defaults | It is listed in `sharedDefaults` and has one **optional** reference to the tenant entity. |
| Unclassified | Anything else. Generation stops, names the object and says how to fix it. |

An unclassified object is always an error, never a warning, because an entity that was forgotten
looks just like one that is shared on purpose. There are three ways out: add the reference, list
the object in `shared` or `sharedDefaults`, or leave it out with the generator's `filter`.

Some shapes need a word more:

- **The tenant is a column on the row itself.** An entity that reaches its tenant only through a
  parent is unclassified until it carries the reference. No generated statement joins to find the
  tenant.
- **A junction** (an object a relationship names in `@through`) declares exactly two references, so
  it has no room for a third. `ownedBy` may name a plain required field on it instead, of the same
  type as the tenant's key: `"ownedBy": { "acme::ProjectLabel": "organisationId" }`. When one side
  of the junction is the tenant itself, that reference is the owner and needs no entry. A plain
  field gets **no foreign key** to the tenant's table; the check on write (below) keeps both ends
  inside one tenant.
- **A single-table hierarchy** has the class of its base. Name the base in the setting, not a
  subtype.
- **A projection** is owned when it carries the owner field of an owned entity, through `extends`.
- **A report** takes its owner from the entity its rows come from: its `@from` entity, or its
  `@spine` entity when it has one. The view gains the owner as a leading column, the
  generated read filters on it, and the response leaves it out. A report with measures and no
  dimension answers no row for a tenant that has no facts.
- **Nested tenants.** When the tenant entity also holds rows that live inside a tenant (a group
  with subgroups), it carries a required reference to itself, named in `ownedBy`. A tenant's own
  row names itself.

Changing the setting changes a report's view, so run your migration tool after you turn it on.

## Saying which tenant the caller is in

`tenantOf` is one function you write, where the service is assembled:

```ts
import { createAcmeService } from "./generated/acme/service/index.js";
import { acmeServiceRoutes } from "./generated/acme/transport/fastify.js";

const service = createAcmeService({
  db,
  tenantOf: (actor) => actor.organisationId,
  policy,
});
await app.register(acmeServiceRoutes, { service, getActor: (req) => req.user });
```

It is required as soon as the package has an object whose rows carry a tenant, so leaving it out
does not compile. It gets the actor your own authentication resolved. Generated code never reads
the tenant from the body, the query string, the path or a header, and URLs do not change.

- No actor: `401 {"error":"unauthenticated"}`.
- An actor for whom `tenantOf` returns nothing: `403 {"error":"forbidden"}`.

A request without a tenant is refused. It never becomes a query without the condition, and it is
never an empty `200`. Reading a shared object needs no tenant.

`tenantOf` answers "which customer". Your `policy` still answers "may this person do this", and
runs first: turn on [`api.guard`](api-contract.md#guarded-crud-routes-apiguard-adr-0066-amendment-1)
so every generated route asks it. Tenant scoping does not say which of a tenant's rows one person
may see.

## What the generated service does

For an owned object:

| Request | Answer |
|---|---|
| Read, update or delete another tenant's row | `404 {"error":"not_found"}`, the same as an id that does not exist |
| List, search, export, and the total | Only the tenant's own rows. The condition sits outside the caller's own `or`, so no filter can widen it |
| Create | The server fills in the owner. It is not part of the input, and a body that names it is handled as any unknown field (`api.unknownFields`) |
| Update | The owner cannot change |
| Write a reference to another tenant's row | `409 {"error":"constraint_violation"}`, the same as a row that does not exist |
| Follow a many-to-many relationship | The junction and the target each carry the condition; another tenant's id answers `200 []` |

For the other classes:

- **Shared:** every tenant reads all rows; a write answers `405 {"error":"method_not_allowed"}`. A
  shared object may reference only shared objects.
- **Tenant:** a tenant reads, updates and deletes its own row, a list returns that one row, and
  `POST` answers `405`. Creating a tenant is an operation you declare.

The condition is part of the write statement as well as of the read before it. On a store without
interactive transactions (Cloudflare D1), the statement alone still keeps the write inside the
tenant. The check on a reference is one extra keyed read per reference to an owned object.

## Built-in rows beside a tenant's own

Use `sharedDefaults` for a table where you ship some rows and each customer adds its own. The
reference to the tenant is optional, and a row whose owner is null is built in.

- A tenant sees the built-in rows and its own, in every read. It never sees another tenant's.
- A tenant creates its own rows only. The server fills in the owner, so no route can create a
  built-in row.
- Updating or deleting a built-in row answers `403 {"error":"forbidden"}`. Another tenant's row
  answers `404`.
- Another object may reference a built-in row or a row of the same tenant.

Reading a tenant's roles is one thing and enforcing them is another: your `policy` decides what a
role allows. Over the `iam` library, [`iamPolicyFile()`](libraries.md#iam-the-generated-policy)
writes that policy.

## Writing shared and built-in rows

These rows are yours, the operator's, and the tenant-facing routes never write them. Write them
from a separate back-office application generated without `tenancy`, from a migration or seed
script, or through a declared operation with its own permission. A built-in row must reference only
shared rows and other built-in rows; nothing generated checks a row you write this way.

## Which generators to use

The scoped statements live in the service, so an owned object needs `serviceFile()` with
`serviceRoutesFile()` (Fastify) or `serviceRoutesHonoFile()` (Hono).

| Generator | With `tenancy` set |
|---|---|
| `service`, `service-routes`, `service-routes-hono` | Scoped as above |
| `queries` | Each function on a tenant's rows takes a required `tenantId`: `findEstateById(db, tenantId, id)`. A shared object's functions are unchanged, writes included |
| Callable procedures | The wrapper takes the tenant and passes it to the parameter that carries it |
| `routes`, `routes-hono` | Refuse an object whose rows carry a tenant, or a writable shared one, and name the service generator |
| `cube-model`, `report-export`, `node-sqlite-queries`, `trace-helper` | Refuse an object whose rows carry a tenant |
| `openapi`, the API docs | Leave the owner out of every input, and leave out the verbs that answer `405` |
| `form` | Leaves the owner out |
| `audit-events` | Each audit row belongs to the tenant of the write; it asks for the overlay that says so ([audit.md](audit.md#reading-the-trail)) |
| `security-tests` | One extra test per object whose rows carry a tenant: another tenant's row answers `404` |

The security tests need one more member on your harness, `otherTenant`: how to sign in to a second
tenant, and the id of a real row it owns. For a shared-defaults object, `sampleId` must return one
of the caller's own rows, because a built-in row refuses a write with `403`.

## What stays yours

- **Code you write by hand.** An operation body and a hook get the tenant as `ctx.tenant`, and can
  call the generated query functions with it. SQL you write yourself is not checked, and neither is
  a reference inside an operation's input: check that it belongs to `ctx.tenant`.
- **An operation on a tenant's rows needs an actor even when it is `@public`.** Without one it
  answers `401`, because there is no tenant to scope to.
- **Views you write.** A projection or report that joins several owned tables is filtered on the
  owner of its own rows. Generated writes cannot create a reference across tenants, so the joined
  rows belong to the same tenant. Rows written another way are not checked.
- **The runtime `ObjectManager`** (`@metaobjectsdev/runtime-ts`) is not generated code and does not
  read this setting. Its queries are not scoped.
- **Claiming it.** To record that hand-written code keeps tenants apart, declare a
  `requirement.architectural` whose `@implementedBy` names the owned objects
  ([requirements](requirements.md)).

## Shared, dedicated and customer-run databases

The same generated code runs all three ways: many tenants in one database, one tenant in a database
of its own, or a copy the customer runs. The owner column and the condition stay in all of them, so
moving a tenant is a copy of rows, with nothing to regenerate. Where a tenant lives is not written
in the model or in this setting; your assembly code picks the database.

A deployment that serves one tenant can pin it in `tenantOf`, so an actor of any other is refused:

```ts
tenantOf: (actor) => (actor.organisationId === SERVED ? SERVED : undefined),
```

## `meta verify` advice

Two choices make it hard to move a tenant to another database later. `meta verify` points them out
and never fails a build over them:

- `WARN_TENANT_SEQUENCE_KEY`: a tenant's rows have a sequence for a primary key, so two databases
  issue the same ids. `"@generation": "uuid"` avoids it.
- `WARN_TENANT_GLOBAL_KEY`: an `identity.secondary` leaves out the owner field, so a value is unique
  across all tenants, and one tenant can learn that another holds it. Add the owner field, or list
  the key when that is what you want:

```json
{ "verify": { "tenancy": { "globalKeys": ["acme::User.byEmail"] } } }
```

`WARN_TENANT_GLOBAL_KEY_UNKNOWN` reports an entry in that list that names no key in the model.

## Other languages

Python, Java, Kotlin, C# and Rust do not generate tenant scoping yet. With `tenancy` in
`.metaobjects/config.json`, each of their generators that writes data access (routes, services,
repositories, the C# `AppDbContext`) stops and says so. Their generators for models, names, prompts,
docs and tests run as usual. Only TypeScript checks what the block says.

## Verified by

- [`fixtures/api-contract-conformance/tenant/`](../../fixtures/api-contract-conformance/tenant/README.md):
  two tenants' rows behind the generated service, on Fastify and Hono.
- [`fixtures/codegen-noop/tenancy/`](../../fixtures/codegen-noop/tenancy/README.md): the output of a
  project without the setting is unchanged.
