# Audit history: who changed what

The `audit` library adds one table that records every change the generated TypeScript service makes:
who made it, when, in which organisation, what the record said before and after, and a reason when
there is one. A generator, `audit-events`, writes the row in the transaction of the change, so you
never have one without the other.

**Preview.** The `audit` library and the `audit-events` generator may change in a minor release.
(`@appendOnly` on `object.entity` is a core metamodel attribute in all six languages.)
**TypeScript writes the rows.** Every port loads the library, and the other ports generate nothing
that writes to it.

## Turn it on

1. Name the library's table layer in `.metaobjects/config.json`:

   ```json
   {
     "libraries": ["audit/db"]
   }
   ```

   `"audit"` alone adds the design and no table. `"audit/db"` adds the table `audit_entry` and the
   view `audit_record`; create them with your migration tool. `AuditEntry` already declares
   `appendOnly: true` in the library.

2. Wire the generator, and leave the table itself out of everything that would offer a write:

   ```ts
   const served = (e: MetaObject) => e.resolutionKey() !== "metaobjects::audit::AuditEntry";

   generators: [
     entityFile(),
     contractTypes(),
     serviceFile({ filter: served }),
     serviceRoutesFile({ filter: served }),
     auditEvents({ omit: ["acme::Session.tokenHash"] }),
   ],
   ```

   Give `openapi`, hook and form generators the same filter. `entityFile()` keeps the table, because
   the generated insert goes through it.

3. Pass the generated hook to each service:

   ```ts
   import { auditPurchasingEvents } from "./generated/acme/purchasing/audit/events.js";

   const service = createPurchasingService<Actor>({
     db,
     policy,
     events: auditPurchasingEvents<Actor>({
       actor: (a) => (a === undefined ? { kind: "system" } : { kind: "user", id: a.id }),
       organisation: (event) => event.actor?.organisationId,
       reason: (event) => event.actor?.reason,
     }),
   });
   ```

`actor` is required. `organisation` and `reason` are optional. A reason is not part of a generated
request body, so carry it on the actor value your `getActor` builds, for example from a request
header, or in an `AsyncLocalStorage`.

**You already have a write hook?** Pass it second: `auditPurchasingEvents(options, myEvents)`. Yours
runs first and both run in the same transaction. When either fails, the change is undone.

The generator refuses to run, and says what to change, when the table is missing or is covered by
the service.

## What a row holds

| Field | Holds |
|---|---|
| `occurredAt` | When |
| `actorKind`, `actorId` | What kind of actor, in your words (`user`, `job`), and which one |
| `organisationId` | The organisation, when there is one |
| `objectName`, `recordKey` | The object's full name and the row's key, as text |
| `action` | `create`, `update`, `delete`, `transition` or `command` |
| `operation` | The operation that made a transition or ran as a command |
| `valuesBefore`, `valuesAfter` | The values, by field name |
| `reason` | Why, when you gave one. At most 2000 characters |

| Write | Before | After |
|---|---|---|
| Create | nothing | every recorded field |
| Update | the changed fields | the changed fields |
| Delete | every recorded field | nothing |
| Lifecycle transition | the state it left | the state it reached |
| Declared command | nothing | nothing: the row says that it ran |

There is one row for each changed record, also when one transaction changes several. An update that
changes nothing leaves no row, and a new `updatedAt` stamp on its own is no change.

A reason or a key that is too long for its column makes the audit write fail, and so undoes the
change. The trail never skips a row quietly.

## Secrets

**A field the model marks as a credential is never recorded.** That is a field with
`@secret: true` (or the deprecated `view.password`), the same fields generated reads leave out, and it also holds inside a stored value
object.

**A secret that carries neither mark is recorded unless you name it.** The `iam` library does not mark
the hash of a session, invitation or API token, so to the model each is an ordinary string. List each
such field in the generator's `omit` option:

```ts
auditEvents({
  omit: [
    "metaobjects::iam::Session.tokenHash",
    "metaobjects::iam::ApiToken.tokenHash",
    "metaobjects::iam::Invitation.tokenHash",
  ],
})
```

An entry covers every object that extends the named one, every field that extends the named field,
and a value object's member wherever it is stored. An entry that names no field is an error. When
only a left-out field changes, the row is still written, with empty values: it says that the record
changed and not how. Names are not guessed: a field called `secret` is recorded until you mark or
omit it.

## Reading the trail

`AuditRecord` is a read-only projection over the view `audit_record`. The generated routes serve it
as a list and a get at `/audit_records`, with filters on the object, the key, the actor, the
organisation and the time. Every write answers `405 {"error":"method_not_allowed"}`. Use your
`policy` or [`api.guard`](api-contract.md#guarded-crud-routes-apiguard-adr-0066-amendment-1) to
decide who may read it.

**With `tenancy` set** ([tenancy.md](tenancy.md)), each audit row belongs to the tenant of the
write, and one tenant can never read another's. The table must say so, so add an overlay to your own
metadata. The generator prints it with your tenant's name filled in:

```yaml
metadata:
  package: metaobjects::audit
  children:
    - object.entity:
        name: AuditEntry
        overlay: true
        children:
          - field.uuid: { name: organisationId, required: true }
          - identity.reference: { name: organisation, fields: [organisationId], references: "acme::Organisation", enforce: false }
```

The hook then takes the tenant from the service, and the `organisation` option is gone. A declared
command that runs with no tenant leaves no row, because the row would belong to nobody.

The organisation column is a UUID. When your tenants have another kind of key, copy the library with
`meta eject audit` and change the field's type.

## With the `iam` library

`audit` does not need `iam` and has no foreign key to it, so a row outlives the user it names.
`actorId` is text. To show a name, join on the user's id as text:

```sql
SELECT r.*, u.username
FROM audit_record r
LEFT JOIN iam_user u ON r.actor_kind = 'user' AND r.actor_id = CAST(u.id AS text);
```

`organisationId` is the `id` of the organisation's `iam_group` row.

## What is not covered

These writes leave no audit row:

- **The flat routes** (`routesFile()`, `routesFileHono()`) and **the generated query functions**. They
  do not go through the service, which has the hook.
- **What a declared command's body writes.** The row says that the command ran, by whom and when.
  When the body changes records through a generated service, passing `ctx.tx`, those changes leave
  their own rows.
- **The runtime `ObjectManager`** and **SQL you write yourself**, migrations included.
- **Cloudflare D1.** With `interactiveTransactions: false` a write opens no transaction and has no
  hook, so the generator refuses to run.
- **Other languages.** Their generated code writes no rows.

Reads and sign-ins are not recorded, and nothing deletes old rows.

## Append-only objects

Declare `@appendOnly: true` (YAML: `appendOnly: true`) on an `object.entity` when its rows are only
ever added and never changed or removed. It is inherited through `extends` like any attribute and
is not tied to the `audit` library: mark any entity of yours.

- **Generated code in all six languages** (TypeScript, C#, Java, Kotlin, Python, Rust) keeps the
  read and insert paths and leaves out update, delete, upsert-that-updates and lifecycle
  transitions. Refused HTTP verbs (`PATCH`, `PUT`, `DELETE`) answer
  `405 {"error":"method_not_allowed"}` where the port answers `405` for a projection. Clients,
  forms, grids, OpenAPI documents and security tests omit edit and delete for the object.
- TypeScript's flat mounts (`routesFile()`, `routesFileHono()`) refuse an append-only object by
  name when they would mount `update` or `delete`. Set the generator's `expose` to leave those
  verbs out and the routes file is made — no mounted verb can change or delete a row.
- The create stays. Leave the object out of the service with `filter`, as above, when callers must
  not add rows either.
- Objects that share one table (a TPH hierarchy or entities targeting the same `source.rdb` table)
  are append-only together.
- **Runtime `ObjectManager`s** (TypeScript, Java OMDB and XML, Python) refuse update and delete of an
  append-only object with a clear error.
- **Database rights.** Only the Node tool writes them, for an app in any language: `meta migrate` on
  PostgreSQL takes the three rights below away from every role but the owner when it creates the table,
  and the `provision.sh` of the compose, systemd and Railway packs grants roles their rights (the
  Cloudflare and Terraform AWS packs write no database grants). Generated role grants omit
  `UPDATE`, `DELETE` and `TRUNCATE` on an append-only table regardless of what the role asks for, and
  `meta verify --db` reports any role that holds one of them.
- **Cascade-delete advice.** `meta verify` advises (`WARN_APPEND_ONLY_CASCADE_DELETE`, never a
  failure) when a relationship or reference delete rule would cascade-delete rows of an append-only
  object.

**Direct SQL is held off only by the database rights above.** Generated code and runtime
`ObjectManager`s refuse updates and deletes, and where MetaObjects writes the rights, application
roles are granted no `UPDATE`, `DELETE` or `TRUNCATE`; direct SQL run under a migration or superuser
role is constrained only by database privileges.

Decision record: [ADR-0074](../../spec/decisions/ADR-0074-append-only-objects.md).
