# ADR-0072: Tenant scoping is a project setting, derived from declared references and enforced by the generators

## Status

**Accepted** (2026-12-24). Built in TypeScript first. This record registers no vocabulary:
`metamodelVersion` and `expected-registry.json` are unchanged by it. It adds one project setting,
`tenancy`, to `.metaobjects/config.json`.

It answers roadmap issue 787 (multi-tenancy) and builds the first, mandatory case of the row scope
planned in issue 757. It builds on ADR-0023 (never invent an attribute a generator can derive),
ADR-0037 and ADR-0070 (the tests a new word must pass), ADR-0066 Amendment 1 (`api.guard`, the
precedent for a project setting every port reads), ADR-0067 (the actor is passed explicitly, never
ambient) and ADR-0039 (resolving accessors). ADR-0073 (row ownership) is its companion: the two
meet on the same generated routes and share one order of steps, written out in ADR-0073.

## Context

An application that serves several customers from one model must keep each customer's rows apart.
Today no port does this. Every generated route in every port addresses a row by its primary key
alone, lists a table with only the caller's own filters, and takes no value from the actor. The one
predicate a generator adds on its own to every statement is the single-table-inheritance
discriminator.

Two downstream consumers built this by hand, and their two versions fail in opposite ways.

- One owns a route generator that takes a list of scoped entities and their scope column as
  generator options. It puts the scope in the key of every statement, stamps it on create, and
  answers "not found" for another scope's row. Its weakness is the list: an entity left out of the
  list is served unscoped, with no warning.
- The other marks tenant-owned entities with a shared abstract base and wraps every repository
  call in a scope taken from a thread-local. It fails closed when no tenant is set. Its weaknesses
  are that an entity which cannot extend the base is missed (it had to switch to "any entity with a
  field of this name"), that a thread-local can carry the wrong tenant across pooled threads, and
  that its build-time check works per class, so one unscoped method in a scoped class passes.

The same application must run in three placements without a second code path:

1. **Shared**: many tenants in one database.
2. **Dedicated**: one tenant in a database of its own.
3. **Customer-run**: a copy the customer runs, with its own database.

### What is already declared, and what is not

"An estate belongs to exactly one organisation" is a relationship, and the metamodel already says
it: a required field with an `identity.reference` to the organisation entity. That fact is true
for every reader of the model. It needs no new word.

Three facts cannot be worked out from the model:

1. **Which entity is the boundary.** Many entities are referenced by many others. Nothing in a
   model says which of them is the one that isolates customers from each other. The same library
   model can be the tenant in one application and an ordinary group in another.
2. **Whether an entity with no reference to the tenant is shared on purpose or was forgotten.**
   Both look the same. This is the silent leak in both hand-built versions.
3. **Which reference is the owning one** when an entity has two references to the tenant entity
   (an owner and, say, a transfer target).

Which placement a deployment uses is not a fact about the model at all. It differs between
environments, so by ADR-0070's "choice" test it is a deployment fact.

## Decision

### 1. One setting; ownership is derived

```jsonc
// .metaobjects/config.json
"tenancy": {
  "tenant":  "acme::Organisation",                 // the entity that is the boundary
  "shared":  ["acme::Country"],                    // deliberately shared by all tenants
  "ownedBy": { "acme::Transfer": "fromOrganisationId" }   // only when derivation is ambiguous
}
```

With `tenancy` absent, nothing in this record applies and every generator's output is byte for
byte what it is today.

With `tenancy` present, each generator that emits data access classifies every object it is asked
to emit, using the resolving accessors (inherited fields count):

| Class | Rule |
|---|---|
| **Tenant** | The entity named by `tenant`. Its rows are addressed by `primary key = tenant`. When the same entity also holds rows that live inside a tenant (a nested group), it carries a required reference to itself naming its tenant, named in `ownedBy`, and a tenant row names itself. |
| **Owned** | Exactly one `identity.reference` to the tenant entity, on one required field. That field is the *owner field*. `ownedBy` names the field when there are two or more such references. |
| **Shared** | Listed in `shared`. |
| **Shared defaults** | Listed in `sharedDefaults`, with one optional reference to the tenant entity (section 5). |
| **Unclassified** | Anything else: no reference, an optional reference, or two references and no `ownedBy`. |

An unclassified object is a **generator error** naming the object and the three ways out: add the
reference, list it in `shared` (or `sharedDefaults`), or leave it out of that generator. An object
listed in `shared` that also derives as owned is an error too. This is the generator's error and not
the loader's (the loader rule): the model is valid, and a project that does not turn tenancy on
never sees it.

**A junction** (an object some relationship names in `@through`) declares exactly two
`identity.reference` children, one per side, so it has no room for a third to the tenant. For a
junction, and for no other object, `ownedBy` may name a plain field that carries the tenant:

```jsonc
"ownedBy": { "acme::ProjectLabel": "organisationId" }
```

The field must exist, be required, not be an array and have the type of the tenant's key; anything
else is a generator error, and so is a junction between owned objects with no entry. When one side
of the junction is the tenant entity itself, that reference is the owner field and no entry is
needed. The owner field is stamped by the server and is never part of the input, as on every owned
object. Because no foreign key ties it to the two rows it joins, creating or changing a junction
row checks that both ends belong to the caller's tenant, with the answer section 3 gives for a
reference on write.

A projection is classified by its own fields: it is owned when it carries the owner field of an
owned entity (inherited through `extends`). A report whose rows come from an owned entity gets the
owner field as a leading dimension in its view, filtered on read and left out of the response. A
view with no declared columns cannot be classified and must be listed in `shared` or left out.

Ownership is always a column on the row itself. An entity that reaches its tenant only through a
parent is unclassified until it carries the reference. A generated statement never joins to find
the tenant.

### 2. Where the tenant value comes from

One function, supplied where the application is assembled:

```
tenantOf(actor) -> tenant id, or nothing
```

It is a required argument of the generated mount whenever the package has an owned object, so
leaving it out does not compile. The generated code never reads the tenant from a request body, a
query string, a path segment or a header, and never from a thread-local or other ambient holder
(ADR-0067 §7). The application's own actor resolver is the one place that decides which tenant a
signed-in person or a token is acting in.

URLs do not change. `GET /estates/{id}` stays `GET /estates/{id}`.

### 3. What the generated code does

For an **owned** object, every statement carries `owner field = tenant` in its own `WHERE`, beside
the key and beside the inheritance discriminator. "Every statement" means:

| Operation | Rule |
|---|---|
| Read one | Keyed by `id AND tenant`. No row: `404 {"error":"not_found"}`, the same answer as a missing id. |
| List, search, export | `tenant AND (the caller's filters and search)`. The tenant term sits outside any caller-supplied `or`. |
| Total | The same `WHERE` as the rows it counts, built once. |
| Create | The owner field is not part of the input. It is stamped from `tenantOf(actor)`. A body that carries it is handled by `api.unknownFields` like any unknown field. |
| Update | Keyed by `id AND tenant`. The owner field is write-once and is not part of the input. Any read-back after the write is keyed the same. |
| Delete | Keyed by `id AND tenant`. |
| Reference on write | A reference to an owned object must resolve to a row of the same tenant (or to a shared object). The check is one keyed read per such reference. A miss answers exactly what that port answers today for a target that does not exist, so the two cannot be told apart. |
| Many-to-many traversal | The junction and the target each carry the tenant term. A source id from another tenant answers `200 []`, as an unknown id does today. A junction between owned objects is itself an owned object. |
| Projection, report | The same term on the view's owner field. Write verbs stay `405`. |
| Inheritance | The tenant term is added to the discriminator term, on base and subtype routes. |
| Generated finders and repositories | The tenant is a required parameter. There is no unscoped overload. |
| Bulk | No port generates a bulk route today. One that does carries the term in the statement and reports only its own tenant's count. |

On a store with no interactive transaction, the term is in the write statement itself. Isolation
never rests on a row that was read earlier.

For a **shared** object, reads carry no tenant term and every tenant may read it. Write verbs
answer `405 {"error":"method_not_allowed"}`, as they do for a projection. A shared row is written
by the operator: from a separate back-office application generated without `tenancy`, or through a
declared operation with its own permission. A shared object may not reference an owned one.

For the **tenant** entity, read, update and delete are keyed by `primary key = tenant`, a list
returns the caller's own row, and `POST` answers `405`. Creating a tenant is a declared operation.

**A request with no tenant** never falls back to unscoped. No actor: `401
{"error":"unauthenticated"}`. An actor for whom `tenantOf` returns nothing: `403
{"error":"forbidden"}`. Never an empty `200`.

**Hand-written code** (declared-operation bodies, hooks, callable procedures) receives the
resolved tenant in its context and the scoped generated finders. A body that runs its own SQL is
not checked. The requirements pillar is where a project claims isolation for such code: a
`requirement.architectural` whose `@implementedBy` names the owned objects, with the generated
security tests gaining one cross-tenant case per owned object.

### 4. The three placements

| Placement | What differs | What does not |
|---|---|---|
| Shared | Nothing. The term does the isolation. | Generated code, schema, owner column, `tenantOf` |
| Dedicated | The assembly code hands the routes that tenant's database. It may pin the one tenant it serves, so any other value from `tenantOf` is `403`. | The same |
| Customer-run | The same as dedicated, on the customer's machine. | The same |

The owner column stays and the term stays on in all three. A dedicated database then answers
exactly what the shared one does. Moving a tenant between placements is a copy of rows, with no
regeneration and no schema change. A connection routed to the wrong database returns nothing
instead of another customer's rows.

Placement is never written in metadata or in `.metaobjects/config.json`. One schema per tenant in
a shared server is the dedicated placement reached through the connection, and needs nothing
generated. Database-enforced row security is a possible second line on stores that have it; it
cannot be the first, because not every supported store has it.

Two advisories from `meta verify`, neither of which fails a build, keep a move possible:

- an owned object whose primary key is a sequence, since two databases will have issued the same
  ids;
- an `identity.secondary` on an owned object that does not include the owner field, since it makes
  a name unique across all tenants, tells one tenant that another holds the name, and blocks a
  merge. A key that is global on purpose is listed in `.metaobjects/config.json` to silence it:
  `"verify": { "tenancy": { "globalKeys": ["acme::User.byEmail"] } }`. An entry that names no
  existing key is reported.

### 5. Tenant rows over shared defaults

Some tables hold rows every tenant sees plus rows one tenant added: built-in roles and a tenant's
own roles. The setting names them in a third list:

```jsonc
"sharedDefaults": ["acme::Role"]
```

A **shared-defaults** object has one *optional* reference to the tenant entity (named in `ownedBy`
when there are two or more). A row whose owner field is null is a built-in row.

| Operation | Rule |
|---|---|
| Read one, list, search, export, total, traversal, finders | `(owner field = tenant OR owner field IS NULL)`, as one bracketed term beside the key and outside any caller-supplied `or`. |
| Create | Stamped from `tenantOf(actor)`. A tenant route can never create a built-in row. |
| Update, delete | `owner field = tenant` only. A built-in row is visible, so refusing it reveals nothing: `403 {"error":"forbidden"}`. Another tenant's row is `404`, the same as a missing id. The write statement itself carries `owner field = tenant`. |
| Reference on write | May point at a built-in row or at the same tenant's row. |

A built-in row may reference only shared objects and other built-in rows. Built-in rows are written
by the operator, as rows of a shared object are.

An object listed in `sharedDefaults` whose reference to the tenant is required, or that has no such
reference, is a generator error. An optional reference on an object that is not listed stays
unclassified.

### 6. Ports and conformance

`tenancy` is read from the shared project file, so every port's reader must know it. **A port
that does not yet generate tenant scoping refuses to generate data access when `tenancy` is set.**
It never ignores the key, because ignoring it would emit unscoped routes for a project that asked
for scoped ones.

A new generated-lane sub-corpus, `fixtures/api-contract-conformance/tenant/`, holds every port to
the table in section 3 with two tenants' rows seeded: read, update, delete, list, total, search,
reference and traversal across the boundary, a body that tries to set the owner, a shared object,
a shared-defaults object (built-in, own and other-tenant rows), and a request with no tenant. A
`fixtures/codegen-noop/tenancy/` fixture proves the output is unchanged without the setting.

In TypeScript the scoped statements live in one place, the service runtime. The flat route mounts,
which issue their own queries, refuse an owned object and name the service generator.

## Alternatives considered

**A new word on the model (the typed scope link of issue 757, used for tenants now).** An
attribute or child node on the entity names its scope, and a second marks a shared entity. It
keeps the fact beside the model, where a snapshot and a documentation generator can read it. It is
not chosen now for four reasons. Ownership itself is already declared by the reference, so the word
would restate it (ADR-0023, ADR-0037 step 0). The boundary is an application's choice about a
model that may be shared, so it fails ADR-0070's reader test for a library entity. A word moves
`metamodelVersion` and must land in every port at once, while a setting can be built port by port
behind a loud refusal. And a setting can be replaced by a word later without a break, while a word
cannot be withdrawn. Issue 757 stays the place where a word is decided, for the scopes that are
not derivable: which of several person references is the owner differs per entity and has no
project-wide answer.

**A convention: a shared base entity, or a field of a fixed name.** Both were tried by a downstream
consumer. The base cannot be extended by every table, and a name is not a reference. Neither says
what a missing marker means.

## Consequences

- A project that does not set `tenancy` gets identical output and pays nothing.
- A project that sets it cannot emit a route for an entity nobody classified. The cost is one line
  per shared entity and one per ambiguous one.
- The `shared` and `ownedBy` lists are facts about single entities kept outside the model. That is
  the weak point of a setting. A metadata snapshot carries them as a named fact block (ADR-0071).
- A junction whose owner is a plain field gets no generated foreign key to the tenant's table. The
  check on write is what keeps its two ends inside one tenant.
- Every write to an object with references to owned objects costs one extra keyed read per
  reference.
- Ports without a generated data layer under their routes (the generated repository is an
  interface the application implements) can force the tenant argument through the interface, and
  can enforce the predicate only once a generated implementation sits behind it.
- An operator who must see across tenants does not use the tenant-facing routes.

## Release

No vocabulary is registered, so `metamodelVersion` does not move. The setting and the TypeScript
generators can go in **1.4.0**, with the other ports' refusal in the same release. Each other
port's scoping is a generator change with a new setting taking effect, and goes in the next
MINOR (**1.5.0**), all four together so the sub-corpus turns on for all of them at once.
`sharedDefaults` is part of the first TypeScript version.
