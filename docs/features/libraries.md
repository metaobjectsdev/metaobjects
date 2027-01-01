# Libraries: declared design you opt into

Most applications contain a handful of models that are not their idea. Users, groups,
roles, permissions. A trace row for every call to a language model. You did not invent
them, you will not differentiate on them, and you will spend a day re-deriving them
anyway — badly enough that six months later someone asks why a grant is a string
compared to a literal in a branch.

A **library** is that design, declared as metadata and shipped with MetaObjects:

```jsonc
// .metaobjects/config.json
{ "schema_version": 1, "sources": [], "libraries": ["iam"] }
```

The neutral `libraries` key is read by all six language surfaces — TypeScript,
Python, C#, Rust, Java and Kotlin ([metadata-sources.md](metadata-sources.md) owns
the per-port read). Java and Kotlin Maven builds also continue to honor
`<loader><libraries>` in `pom.xml` and combine both lists without duplicates.

An agent working in your repo can now see that the capability exists, resolve against
it, and build on it. Nothing else happens — which is the part worth reading twice.

## A library is LAYERED, and the core layer is INERT

A library ships its **core model**, its **DB persistence** and (where it has one) its
**UI rendering** as separate layers. You take as much of it as you want:

```jsonc
"libraries": ["iam"]                        // core model only — inert
"libraries": ["iam", "iam/db"]              // + persistence: the tables
"libraries": ["iam", "iam/db", "iam/ui"]    // + UI
```

**The core layer declares no `source.rdb`, and a sourceless object is inert by a
contract that already shipped.** `meta migrate` skips an object with no writable source
and codegen emits no route, queries, hooks, grid or form for one (both citing #248:
persistability derives from source presence, never from the object subtype). So
`libraries: ["iam"]` adds **zero tables, and no persistence, API or client code**. The
design is present and resolvable; the schema is a second, separate decision. The entity
generator, if you have wired it, does emit one type-only module per library entity —
which is the next paragraph, and the whole of what the core layer costs you.

A sourceless object still gets a type-only interface, so `extends` and references work
against it from day one.

`"iam/db"` **implies** `"iam"`, and the implication is not a convenience: a db layer is
nothing but `overlay: true` redeclarations, and an overlay whose target was never
declared is `ERR_OVERLAY_NO_TARGET`. A token whose LAYER is unknown is dropped WHOLE
rather than reduced to its core — implying the core from a mistyped `iam/database` would
hand you an inert core and no tables, with no diagnostic.

A library may also ship an **add-on layer**: a capability beside its core design, which you
opt into by name and which nothing else brings in. `iam` has one, the
[sign-in records](#iam-the-sign-in-records), in the same two halves: `iam/signin` is inert
and `iam/signin-db` adds the tables.

An unknown library name is refused by the config reader with the tokens this build
actually ships (`ERR_UNKNOWN_LIBRARY`). Skipping it silently would resurface later as
`ERR_UNRESOLVED_SUPER` pointing at your own metadata — the wrong place to go looking.

## Finding one: they are rows in the generator catalog

There is one door, not two:

```bash
meta gen --list --format json --probe
```

Library rows carry `kind: "library"`, a `useWhen` sentence, the `layers` you can select,
the `packages` the library owns, and a computed `provides` — how many entities, how many
abstracts, how many requirements are in the box. With a project present there is also a
`project` block: which layers you selected, how many tables and requirements they added
*here*, which of your entities `extends` into the library, and any generator the library
implies that you have not wired.

The rule for an agent is the one the `metaobjects-codegen` skill states: **if a
`useWhen` matches the capability you are about to model, opt in and adapt rather than
author.**

## Copy is the expected mode

**A library is first a reference — something to copy and make your own.** That is the
same ruling ADR-0034 made about generators: the reference templates are copied into your
repo because you own your code. Metadata is no different.

| you want to | door |
|---|---|
| **the design, as a starting point you own** — rename the package, delete what you do not need, change a PK strategy, keep the requirements and edit them | **`meta eject <library>`** — the expected path |
| a new shape sharing a library base, tracking upstream | `extends` |
| add to a shipped node while tracking upstream (fields, indexes, views) | `overlay: true` on the same `(type, metaobjects::<lib>::Name)` |
| change a shipped requirement's verdict while tracking upstream | `overlay: true` on the requirement node |

```bash
meta eject iam
```

copies the core and db layers into your project's **first declared source root** (resolved
through your `sources` — never a hard-coded directory name), as `meta.iam.model.yaml`,
`meta.iam.db.yaml`, `meta.iam.requirements.yaml`, each stamped with a provenance header.
It does not edit your config, and it never overwrites a file without `--force`.

An add-on layer is copied too when your project already opts into it, or when you name it:
`meta eject iam/signin-db` copies the library with its sign-in records. Otherwise the command
says which ones it left out.

**One step remains, and the loader enforces it: remove the library from `libraries`.**
Left there, the shipped tree and your copy both load and merge — and the merge is
asymmetric. Additions in your copy take effect; **deletions do not**, because the library
still declares what you removed. That is `ERR_LIBRARY_PACKAGE_COLLISION`, refused at
load rather than left to be discovered.

The mirror error is `ERR_LIBRARY_PACKAGE_NOT_OWNED`: a **new** node declared into a
package a library owns while that library is opted in. A later release of the library
may ship a node of that name and merge into yours. Declare it in a package you own and
`extends` the library's node, or say `overlay: true` and mean it.

### Staleness, after you own it

```bash
meta eject --list
```

reports, per ejected library, whether your copy is `identical` to the shipped tree or
`differs`, with three counts: nodes **changed**, nodes **only upstream** (the library
gained one, or you deleted it) and nodes **only yours**. The comparison runs through the
canonical serializer in own mode, so re-indentation and key order never show up — only a
declaration that actually changed. Nodes are matched by NAME with the package
neutralized, because renaming the package is something you are invited to do and is not
drift.

`meta verify` also advises on any node under `metaobjects::` in your own metadata that
carries no ejection provenance — a hand-copy whose origin nothing can reconstruct, or a
package name that will collide the day a library ships into it.

## Requirements come with the design

A library ships `requirement.*` nodes describing what its model promises, and on opt-in
they enter your ledger with no new machinery. One reading rule, and it is load-bearing:
**`live` in a library means "the model as shipped realises this"**, never "your
application does". Behaviour the model cannot carry ships as `partial` +
`disposition: accepted` with a note naming what you must do.

**Object coverage activates on requirements YOU authored.** A library cannot volunteer
you for the unclaimed-entity gate: opt into `iam` with no ledger of your own and
`meta verify` prints its entries, checks them, and says `coverage: not measured (no
project-authored requirements)`. Write your first requirement and coverage turns on —
over the library's entities too, which by then its own ledger claims, so they add no
warnings.

To disagree with a shipped requirement, overlay it: same `(type, package::path)`,
`overlay: true`, your `status` / `disposition` / `notes`. Addressing a nested node means
re-declaring its ancestors, and **every one of them must also carry `overlay: true`** —
left plain, each emits `WARN_DUPLICATE_DECLARATION`, so a depth-4 tree costs three
warnings to change one leaf.

## Generators a library implies

A library may declare generators its design implies, each with an **anchor** — the
library node the generator keys on. `ai` declares `trace-helper`, anchored on
`metaobjects::ai::LlmCallBase`.

Nothing is wired for you. Two self-extinguishing warnings do the rest: *library opted
in, implied generator not wired* and *generator wired, its library not opted in*. The
second matters more than it looks: a generator whose anchor is absent matches nothing
and emits zero files, which reads exactly like "my model has no trace entities yet".

## What belongs in MetaObjects: four kinds of package, five tests

MetaObjects ships four kinds of package. They differ in who owns the result:

| kind | what it is | ownership |
|---|---|---|
| **Vocabulary** | metamodel types and attributes | core or a provider pack, not ejectable: the metadata you write with it is already yours |
| **Library** | `library/<name>/` with a `library.json`: metadata and requirements (`iam`, `ai`, `audit`, `timers`) | `meta eject <library>` (above) |
| **Catalog generator** | a row in `meta gen --list` | import it as shipped, or eject it, except `template` and the package-only rows ([ADR-0034](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md), Amendment 5). A library may imply one only when it anchors on a library node (above). |
| **Runtime helper** | an Apache-2.0 per-port package that generated code imports | copied by the route generator's eject, helper runtime included ([ADR-0034](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md), Amendment 3) |

Something new belongs in this project only if it passes **all five** tests:

1. Most apps would otherwise re-derive it by hand.
2. It is model-shaped: derivable from declared metadata.
3. It can be carried in all six ports, each in its own language's standard way.
4. Its default needs no copyleft or commercial dependency.
5. It ships as `preview` until one external adopter runs it with the drift gate enforced
   ([compatibility-policy.md](../compatibility-policy.md)).

Anything else stays with the adopter (policy, presentation, branding, scheduling) or in a
separate project.

**Worked example, reporting** ([reporting.md](reporting.md)). The vocabulary (dimensions,
measures, segments, `object.report`) is a provider pack, composed by default
([Where vocabulary lives](extending-with-providers.md#where-vocabulary-lives)). The planned `reporting` library holds
metadata only, so opting in adds no code. Exporting to another tool and dashboards are
catalog generators, one per heavy format, so an adopter never takes a dependency they did
not wire: `cube-model` ships today, a dashboard generator does not exist yet.

## What ships today

| library | what it is | stability |
|---|---|---|
| `iam` | Users, nestable typed groups inside organisations, built-in and per-organisation roles as permission bundles, grants global or scoped to a group. Groups and roles can belong to an [organisation](#iam-organisations-memberships-and-permission-keys). An optional add-on layer holds the [sign-in records](#iam-the-sign-in-records). Nine entities, and six more in the add-on; grants are two junctions rather than one with a nullable scope, because a NULL in a unique key is distinct from every other NULL in SQL. | `preview` |
| `ai` | The LLM-call trace envelope: what was asked, what came back, what it cost, how long it took. | `stable` |
| `audit` | One append-only record of who changed what, in which organisation, with the values before and after and an optional reason. The `audit-events` generator writes the rows, in TypeScript. See [audit.md](audit.md). | `preview` |
| `timers` | One guarded `GET /timers` read address (`timers.read`) for a process's recorded call timings, with five filters and compact text or JSON output. No tables; answering code in TypeScript (`@metaobjectsdev/runtime-ts`), Java and Kotlin (`com.metaobjects.spring.TimersRoute`), C# (`MetaObjects.AspNetCore`, `MapTimersRoute`), Python (`metaobjects.timers_endpoint.timers_router`), and Rust (`metaobjects::timers_endpoint`, `meta_http::timers_router`). See [typescript.md](../ports/typescript.md#reading-timings-the-timers-library), [java.md](../ports/java.md#reading-timings-the-timers-library), [kotlin.md](../ports/kotlin.md#reading-timings-the-timers-library), [csharp.md](../ports/csharp.md#reading-timings-the-timers-library), [python.md](../ports/python.md#reading-timings-the-timers-library), and [rust.md](../ports/rust.md#reading-timings-the-timers-library). | `preview` |

`preview` means the SHAPE may change within a MINOR; `stable` means additive-only. See
[compatibility-policy.md](../compatibility-policy.md). Copy-and-own is the real answer
to both: a later change to a library reaches only the adopters who chose to track it.

## `ai`: LLM call trace and sub-cent costs

`metaobjects::ai::LlmCallBase` carries two cost fields:

- **`costMicros`** (`field.long`, integer USD millionths — `$0.0015` is `1500`): **sum `costMicros` for spend totals.** Sub-cent calls (such as small or cached model calls) are preserved without truncating to `0`.
- **`costMinor`** (`field.currency`, integer USD cents): retained for backwards compatibility. When a caller passes `costMicros` to the LLM call recorder, the recorder derives `costMinor` automatically using integer half-away-from-zero rounding (`1 cent = 10,000 micros`) so the two columns never disagree; supplying both with conflicting values is refused with an error. Legacy callers that pass only `costMinor` keep `costMinor` with `costMicros = null`.

The runtime LLM call recorder and `trace-helper` generator ship in TypeScript (`@metaobjectsdev/runtime-ts`), Python (`metaobjects.runtime`), and Java (`metaobjects-omdb`). C#, Kotlin, and Rust have no LLM call recorder yet (known gap — see [language-differences.md](language-differences.md#trace-helper)); applications in those languages write rows directly to their `LlmCallBase` table using `costMicros`.

## `iam`: organisations, memberships and permission keys

**An organisation is a `Group` row that names itself.** Every group carries a required
`organisationId`. A team names its organisation; the organisation's own row carries its own
`id`. A group's key is unique within its organisation, so two customers can each have a
`finance` group.

```sql
-- the organisation: organisation_id is its own id
INSERT INTO iam_group (id, group_type_id, organisation_id, key, name)
VALUES ('0190…a1', '<tenant type>', '0190…a1', 'acme', 'Acme');
-- a team inside it
INSERT INTO iam_group (id, group_type_id, organisation_id, key, name)
VALUES ('0190…b2', '<team type>',   '0190…a1', 'finance', 'Finance');
```

Because the row names itself, your application chooses the organisation's `id` before the insert.
A generated create route cannot do that, since it drops a client-sent generated key
([api-contract.md](api-contract.md)): create organisations in your own code, and teams through
either. An organisation's own key is unique only within itself, so if you look organisations up by
key, for example from a subdomain, check that key yourself.

**An application without tenants** creates one organisation row when it is set up and puts that id
in every group. Keys are then unique across the application, as before, and every role leaves
`organisationId` empty.

**A role is built in or belongs to one organisation.** An empty `organisationId` means a built-in
role that every organisation sees. The roles to offer an organisation are those with its id plus
those with none. A role's key is unique among one organisation's roles, and an organisation may
reuse a built-in role's key.

Two built-in roles sharing a key is a separate case, because empty owners count as different values
in a unique key. `iam/db` adds a partial unique key for it, `uqBuiltInRoleKey`, on Postgres, SQLite
and D1. **MySQL has no partial indexes, so there the library cannot state the rule.** The generated
Drizzle mapping widens that key to the whole table, and a schema created from it stops an
organisation reusing any other role's key. On MySQL, run `meta eject iam`, delete `uqBuiltInRoleKey`
from your copy, and check the key when you write a built-in role.

**A membership has a status and a source.** `status` is `invited`, `active` or `suspended`;
`source` is `manual`, `invitation`, `sign_in` or `provisioning`. They default to `active` and
`manual`, so adding someone by hand still needs only the user and the group. `User.groups` returns
every membership whatever its status, so a permission check must also require `status = 'active'`,
as [the generated policy](#iam-the-generated-policy) does.

**A permission key is a dotted name** such as `purchasing.approve`: letters, digits and underscores
between dots. That is the form `@permission` accepts, so one text is both the row's `key` and the
value on the operation it guards. A key with a colon or a hyphen is refused by `@permission`.

The schema does not check that a parent group, or a role granted in a group, belongs to the same
organisation. The library's ledger records that as an accepted gap (`organisationOwnership`) for
your own code to close.

## `iam`: the generated policy

The generated service and guarded routes ask a `policy` whether the caller may do something
([business rules](business-rules.md)). In TypeScript, `iamPolicyFile()` writes that policy: it reads
the roles the actor holds in the current organisation and the permissions those roles hold. It
needs the tables (`"libraries": ["iam/db"]`) and is opt-in, so a project that does not list it gets
the same output as before.

```ts
import { entityFile, iamPolicyFile, securityTests, serviceFile } from "@metaobjectsdev/codegen-ts/generators";

generators: [entityFile(), serviceFile(), iamPolicyFile(), securityTests() /* ... */],
```

| File | What it holds |
|---|---|
| `security/permissions.ts` | `Permissions`: every permission the model asks about, sorted, with the type `Permission`. Both the declared `@permission` names and the names derived where a point declares none. |
| `security/policy.ts` | `iamPolicy()`, `missingPermissions()` and `seedPermissions()` |
| `security/policy.test.ts` | Proves the policy on your test database. Written by `securityTests()` when both generators run. |

```ts
import { iamPolicy, seedPermissions } from "./generated/security/policy.js";

const organisationOf = (actor: Actor) => actor.organisationId;
const policy = iamPolicy({ db, userOf: (actor: Actor) => actor.userId, organisationOf });

await seedPermissions(db); // when you deploy, after the migrations
const service = createAcmeService({ db, policy, tenantOf: organisationOf });
```

**Ask many questions, read once.** `policy` reads the tables for every question, at most twice each.
A page that asks about twenty buttons reads them twenty times over. Where a request begins, make the
form for that request and use it in its place:

```ts
const inRequest = policy.forRequest(); // one line, once per request
const service = createAcmeService({ db, policy: inRequest, tenantOf: organisationOf });
const mayApprove = await inRequest.allows("purchasing.approve", actor);
```

It reads what the person holds in the current organisation once, in at most two reads, and answers
every question of the request from that, also questions asked at the same time. The rules and the
answers are those of `policy`:

- **Make a new one for each request and never keep one.** It goes on counting a role that was taken
  away after it read, also when the same request took it away outside a transaction. The next request
  reads again.
- **A question with a transaction** (`tx`) reads through that transaction. It neither uses nor changes
  what the request keeps. The connection you gave as `db` is not a transaction, so the generated
  services' plain reads are answered from what is kept.
- **Another person or another organisation** in the same request gets its own read.
- **A read that fails** throws for every question waiting for it and is not kept.
- `userOf`, `organisationOf` and `allowsRow` are still called for each question, so keep them cheap.

The flat routes take their policy once, when they are mounted, and ask one question per request, so
give them `policy` itself.

**What counts**

| Role | Counts when |
|---|---|
| Granted in a group (`GroupMemberRole`) | The group belongs to the current organisation, the user's membership of that group is `active`, and the role is built in or belongs to that organisation. A role limited to a group type counts only in groups of that type. |
| Granted to the user (`UserRole`) | The role is built in and not limited to a group type. It then counts in every organisation, because the grant names none. |

An organisation's own roles count the same as the built-in ones. To give someone a role across a
whole organisation, grant it in the organisation's own `Group` row. A role held in a team counts for
the organisation, not only for that team's things, and it does not pass down through `parentId`.

**What is refused:** no actor, a user who does not exist or is not `active`, a permission the model
does not declare, no current organisation (for a role held in a group), and a membership that is
missing, `invited` or `suspended`. When the user's membership of the organisation itself is not
active, no role held in its teams counts either. A database read that fails throws, so the request
fails; it never allows.

**There is no administrator role and no bypass.** The library ships no roles. A role that may do
everything is a role you create and give every permission, for example from the list
`seedPermissions` returns.

**Which organisation?** `organisationOf` is yours and answers the id of the `Group` row that names
itself:

- With [`tenancy`](tenancy.md) set to `metaobjects::iam::Group`, pass the function you pass as
  `tenantOf`. If your tenant is an entity of your own, return the id of its `iam` organisation.
- Without `tenancy`, return the organisation the user picked, for example from the session. You need
  not check that they belong to it: with no active membership, no role held there counts.
- An application without tenants returns the id of its one organisation row.

**Permission rows follow the model.** A role can hold a permission only when `iam_permission` has a
row for its key. `seedPermissions(db)` adds the missing rows and returns their names. It grants
nothing, and it changes and removes no row, so a permission the model no longer declares keeps its
row until you delete it. `missingPermissions(db)` reports without writing; check it at start-up if
something else fills the table. A permission longer than the key column stops generation.

**What is acted on.** `policy.allows(permission, actor, row, input, tx)` receives the row and the
input wherever the generated code has them, and reads in the caller's transaction when there is one.
This policy answers from roles alone.

**Your own limit on one record.** Switch on
[`api.rowCheck`](api-contract.md#one-record-at-a-time-apirowcheck-adr-0073) and pass `allowsRow`. No
generated file changes:

```ts
const policy = iamPolicy({
  db, userOf, organisationOf,
  allowsRow: ({ permission, actor, row }) =>
    permission !== "acme::notes.Note.update" || (row as Note).authorId === actor.userId,
});
```

It is asked only after a role has allowed the permission, and only when there is a row or an input
to judge. `true` allows and anything else refuses, so it can narrow what a role gives and never widen
it. On a create `row` is `undefined` and `input` holds the new values. Leave `allowsRow` out and the
policy answers as before.

Without `api.rowCheck` the policy has no `allowsRow`, and the derived record routes hand it no row.

**Testing it.** `securityTests()` writes `policy.test.ts` beside the suite. It covers a role with
and without the permission, a customer's own role, a role held in a team, another organisation's
role, a membership that is not active, and an unknown permission. It asks each of these of both
`policy` and `policy.forRequest()`, and proves what a request keeps and what it does not. It inserts
rows with new ids, so give it a migrated test database, from the harness file the suite already uses:

```ts
// security/security.harness.ts, beside `harness`
export const policyHarness: PolicyHarness = { db: () => testDatabase };
```

`policyHarness.extra` gives values for required columns you added to the library's entities.

Nothing is kept between requests, so a role taken away stops counting on the next request. The other languages do not generate this policy yet.

## `iam`: the sign-in records

Signing people in needs more rows than users and roles. They are an add-on, so an application
that names only `iam` or `iam/db` gets none of them:

| token | what it adds |
|---|---|
| `iam/signin` | the six records below and their requirements, with no tables. Implies `iam`. |
| `iam/signin-db` | six tables for them. Implies `iam/signin` and `iam/db`, because the new tables have foreign keys to the users, groups and roles. |

| record | what it holds |
|---|---|
| `Invitation` | an offer to join one organisation: the address, the role it grants, who sent it, its expiry, and whether it is pending, accepted or revoked |
| `Session` | one signed-in device of a user: expiry, last use, revocation |
| `ApiToken` | a named token that acts as one user in one organisation: expiry, last use, revocation, who created it |
| `SignInConnection` | how one organisation signs in through an outside provider: OpenID Connect or SAML, the issuer, the client id |
| `EmailDomain` | a domain an organisation claims, the DNS text that proves it, and when that was verified |
| `UserIdentity` | the link from a user to their id at a provider (`subject`) and at a provisioning service (`externalId`, as in SCIM), each unique within one connection |

The library declares the records. Signing in, sending the invitation and answering a
provisioning service are your application's code.

**No secret is stored readable.** An invitation, session or API token row holds `tokenHash`, a
hash, and `tokenPrefix`, the first few characters, so a person can tell two tokens apart. You
show the token once and never store it. A token is long and random, so SHA-256 is enough and
lets you find the row by its hash. A connection holds `clientSecretKeyName`, the **name** of the
key in your own key store, and never the client secret. `User` still has no credential field.

**What your code must check**, because a schema cannot. The library's ledger records each one as
an accepted gap:

- A row found by its hash counts only while `revokedAt` is empty and `expiresAt` has not passed;
  an invitation must also be `pending`.
- `organisationId` must name an organisation, a group that names itself, and not a team. A role
  an invitation grants must be built in or belong to that organisation, and a sign-in or a
  provisioning call may only touch its connection's organisation.
- **A generated read route returns every unmarked field, `tokenHash` included.** `@secret` marks a
  field as stored but never served (and ignored on generated writes). The `iam` library does not
  mark its token hashes yet, because a generated create of `Invitation`, `Session` or `ApiToken`
  takes the hash as input. A project that does not create them through generated routes can add
  `@secret` by overlay; otherwise leave them out of your route generator with its `filter`, and
  serve an `object.projection` without the hash where a screen needs the list.

**One organisation holds a domain verified.** Any organisation may claim a domain, or the first to
type it would block its real owner. `iam/signin-db` adds a partial unique key over verified rows,
`uqVerifiedEmailDomain`, on Postgres, SQLite and D1. **MySQL has no partial indexes**, and the
generated Drizzle mapping widens the key to the whole table, so there a claim alone would block
the owner. On MySQL, run `meta eject iam/signin-db`, delete `uqVerifiedEmailDomain` from your copy,
and check the rule when you verify a domain.

Compare domains and email addresses in lower case; the keys compare text as it is stored.

## Scope, stated plainly

A library's nodes are generated, migrated and ledgered **as if you had written them** —
the opposite of a [metadata dependency](metadata-dependencies.md), which is someone
else's model you must not drift from and is excluded from your codegen, schema and
ledger by default. You opt into a library to *have the thing*. The layering is what
keeps that from meaning "nine tables you did not ask for": the core layer produces
nothing until you add `db`.
