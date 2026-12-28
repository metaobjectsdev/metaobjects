# ADR-0070: Systems, estates and APIs

## Status

**Accepted** (2026-11-25), for release 1.4.0. This record registers no vocabulary:
`metamodelVersion` and `expected-registry.json` are unchanged by it. The vocabulary it decides
lands in later changes, each of which moves the manifest itself.

It revises two decisions of the earlier semantic-infrastructure design ("round 1"), which was
never recorded as an ADR and never built in core: the per-environment node as the last settings
layer (call 5 below), and one role reading two other systems' databases (call 9). It amends
[GOVERNANCE.md](../../GOVERNANCE.md#extension-packs-and-the-core-metamodel) for one promotion
(below). It builds on ADR-0007 (the source catalog), ADR-0023 (no attribute a generator could
compute), ADR-0030 (the API surface and the organization tier), ADR-0037 (subtype, attribute or
nothing), ADR-0042 and ADR-0059 (how references resolve), ADR-0066 (the API vocabulary) and
ADR-0069 (independent packs).

## Context

Since 1.3.0 an estate is described by independent packs (`packs/systems`, `delivery`, `config`,
`railway`, `cloudflare`). They are TypeScript only, unpublished (`"publish": false`), and some of
their vocabulary does not hold up when a second organization reads the same file:

- `system.internal` and `system.external` describe the reader, not the system. A vendor's
  product is internal in the vendor's repository and external in its customer's.
- Product and platform names are subtypes (`deployment.railway`, `deployment.worker`,
  `vault.infisical`, `cloudflare.d1`). Moving a system to another platform would change the
  model.
- Region codes, replica counts and sizes sit on deployment nodes, though they differ between
  production and a preview of the same system.
- Nothing in the provider definition format can say what a reference may point at, so
  `System.child` references are resolved by hand-written code in one pack
  (`packs/systems/typescript/src/refs.ts`), in TypeScript only.
- Core's API vocabulary (ADR-0066) has request and response only. Events and file feeds between
  systems have no words.

A design for systems, organizations, locations, environments, deployments and APIs was written
against a fictional five-organization estate (six systems, every resource kind, all three API
styles, data confined to Europe and the US) and three ways to deploy it with only the settings
changing. It put seventeen calls to the captain, who accepted every recommendation on
2026-11-25.

## The test every subtype and attribute passes

Asked in order; the first "no" decides.

| # | Question | If no |
|---|---|---|
| 1 | **Reader.** If another organization loaded this file, would it still be true, word for word? | Not metadata. Derive it from relationships that are true for everyone (owner, deployment, grant). |
| 2 | **Platform.** If every product and platform underneath were replaced, would it still be true? | A setting. |
| 3 | **Choice.** Must it be the same in every environment the system runs in? | A setting. |
| 4 | **Kind** (ADR-0037). Does the thing have attributes, children or rules of its own? | An attribute, or nothing when it can be computed. |

Words that fail question 1 on sight: internal, external, ours, theirs, local, remote, upstream,
downstream, vendor, customer, partner, third-party.

## Decision

The seventeen calls, as accepted. Names in `code` are the vocabulary each later change
registers.

### A. The model

1. **One kind of system.** `system.software`, with `@owner` naming an organization. Whether a
   model deploys a system is derived from the `deployment` nodes in its own sources, never
   declared. A party that publishes no metadata is written down by whoever depends on it, under
   the party's own package name, so that nothing changes but a deleted file when the party
   publishes.
2. **Organizations.** `organization.company` and `organization.unit` (a unit is a child of a
   company or of another unit). No `vendor` or `customer` kind: both fail the reader test.
3. **Jurisdictions.** `location.jurisdiction` is a node, with `location.region` as its children
   and `location.zone` under a region. Jurisdictions do not nest in 1.4.0, so a region belongs to
   exactly one jurisdiction.
4. **Environments.** One kind, `environment.stage`, with `@owner`, `@purpose` (`production`,
   `staging`, `test`, `development`) and `@lifespan` (`standing`, `ephemeral`). Where an
   environment runs, a laptop included, is a setting.
5. **Deployment and provision nodes carry no platform, product or size. Revises round 1.** A
   `deployment.system`, `deployment.app` or `provision.resource` says what runs or is kept, in
   which environment, at which locations, and `@mode`, `@replication` and `@consistency`.
   Platform, product, size, counts, host names and identifiers move to the settings, keyed by the
   node's name. Round 1 made the node the last settings layer, able to carry sizes and platform
   values; that is withdrawn. `ERR_SETTING_NAMES_NOTHING` guards the name key and ships with the
   first settings change that reads it.
6. **More than one region.** `@mode`: `activeActive`, `activePassive`. `@replication`: `none`,
   `standby`, `multiWriter`. `@consistency`: `strong`, `eventual`. A deployment or resource in
   more than one region must state them; nothing defaults. A consumer reaches the provider copy in
   its own region, else in its own jurisdiction, else the only one, and is given each address
   when several remain. That last rule is tried on the fixture before it is fixed.

### B. Resources, grants and APIs

7. **A grant points with `@resource`**, the same word `source.rdb` uses, and `grant.api` points
   with `@api`. Round 1's `on` is not used (a YAML 1.1 parser reads it as `true`).
8. **Queues and streams are two kinds**, `resource.queue` and `resource.stream`, with
   `grant.queue` and `grant.stream`. Whether a message can be read again changes how the
   consumer is written.
9. **Another system's data. Reverses round 1's example of one role reading two other systems'
   databases.** A grant on a resource names a resource of the role's own system
   (`ERR_GRANT_CROSSES_SYSTEM`); another system's data is reached through an API it provides.
   The one exception is declared by the owner: the system that owns the data may declare a
   `role.token` carrying the grant, with `@heldBy` naming the system that uses it. **`@heldBy`
   is widened** to accept a system as well as an organization. Nobody can grant themselves access
   from their own repository.
10. **The API vocabulary goes into core's experimental API provider** (`spec/metamodel/api.json`,
    provider `metaobjects-rules`, ADR-0066): `api.eventing` with `operation.event` and
    `binding.messaging` (an optional `@protocol` pin, a protocol and never a product);
    `api.batch` with `operation.export`, `operation.import` and `binding.file`; `app @provides`;
    `resource @carries`; `grant.api`. `@availableBy` takes a day for weekly and monthly feeds.
    The `binding.file` attributes stay experimental until one real feed has been modelled.

### C. Enforcement and where things live

11. **Reference restrictions are data, read by every port.** The provider definition format
    gains a reference facet on an attribute: the target type, the admitted subtypes, and whether
    the target must be in the same system, with the codes to raise. Every port's spec reader
    reads it and every loader enforces it; the loader resolves `System.child` with a lookup typed
    by the attribute, so a role and an app in one system may share a name. The format is
    [`spec/metamodel-definitions.md`](../metamodel-definitions.md), "The reference facet".
12. **Where the vocabulary lives: split by what another repository can import.** Core carries
    `organization`, `system`, `app` (`service @public`, `client @shell`, `job @schedule`
    `@extracts`, `@runsAs`), `build.image`, every `resource` kind (`rdb`, `keyValue`,
    `objectStore`, `document`, `search`, `queue`, `stream`, `volume`) with `@residency` and
    `@carries`, the four `role` kinds with `@memberOf`, `@heldBy` and `@credential`, a `grant`
    per kind and `grant.api`, `source.document`, `source.search`, `source.rdb @resource`, and the
    API vocabulary. The delivery pack carries `location`, `environment`, `deployment` and
    `provision`. An entity file names its resource, so the resource and its system must load in
    every port; nobody imports another company's estate, so the estate words stay in a pack
    beside the generators that read them.
13. **Secret stores are a setting** (`secrets.stores`). `vault.infisical` stops being a subtype.
    `@secret` on a setting and `@credential` on a grant stay in the model.

### D. Testing

14. **The fictional estate becomes a conformance fixture in step with the work.** Its systems
    half and cases land with the core vocabulary, its estate half with the model rules, and each
    setup's expected output with the emitter that writes it.
16. **Which ports run the model rules.** References and closed values run in every loader. The
    whole-model rules run in `meta verify` through a new hook that lets a provider register rules
    over the loaded model. The cases file is written so any port can run it.
17. **The doctor reports and never writes. Revises a detail of round 1.** A missing generated
    credential is created by the provisioning step or the secret-copy script, never by the
    doctor.

### E. Delivery

15. **The order of work.** References and vocabulary; then the model rules with the fixture;
    then Compose for every kind of resource on one site; then Railway; then the doctor.

### Rulings on how the calls apply

Made when the calls were split into changes for 1.4.0:

- **Parity.** Whatever is core runs in every port at full parity: TypeScript, C#, Java (and
  Kotlin through it), Python and Rust. Rust is never preview or exempt for core. This covers the
  reference facet, the core vocabulary, the rule hook and the rules over core vocabulary (API,
  reference and extract rules), which every port's `verify` runs. Call 16's "TypeScript first"
  applies only to rules over vocabulary in an independent pack (placement, residency, settings),
  which ADR-0069 §6 lets run where the pack is carried.
- **Settings live in a separate settings file that only TypeScript reads.** They are not new keys
  in `.metaobjects/config.json`, so no other port's config reader changes.
- **Terraform targets AWS. Cloudflare stays on wrangler.** The existing Cloudflare emitter keeps
  writing `wrangler.jsonc`; the Terraform work starts with Amazon. This replaces the design's
  "Terraform starts with Cloudflare", which call 15 above therefore does not list.

## The promotion into core, and GOVERNANCE.md

Call 12 moves vocabulary that the `systems` pack registers today into core, and renames some of
it on the way: `resource.database` becomes `resource.rdb`, `resource.bucket` becomes
`resource.objectStore`, `resource.keyvalue` and `resource.cache` become `resource.keyValue`, and
`system.internal` and `.external` become `system.software`. GOVERNANCE.md says
core vocabulary needs a second independent consumer and that a promoted attribute keeps its name
and meaning. This promotion is a recorded exception to both, for three reasons:

- every pack involved is `"publish": false`, so no adopter's model loads under the old names;
- the renames are what the reader and platform tests require, so keeping the old names would
  keep vocabulary this record rules out;
- the second-consumer rule protects core from vocabulary one adopter needs; here the need is
  structural, because an entity file in every port names its resource.

The exception covers the vocabulary named in call 12 only. The change that registers it in core
removes the overlapping types from the pack in the same pull request and states the mapping from
each old name to its new one.

## Consequences

- Wave by wave, 1.4.0 adds the reference facet to every port's spec reader, then the core
  vocabulary (moving `metamodelVersion` to 1.4), then the fixture, the rule hook, the pack moves
  and the emitters. Each change follows this record; none of them needs a new decision for what
  is settled here.
- The existing reference codes stay (`ERR_INVALID_RELATIONSHIP`, `ERR_INVALID_REFERENCE`,
  `ERR_UNRESOLVED_OBJECT_REF`). `ERR_REF_UNRESOLVED` and `ERR_REF_WRONG_KIND` apply only to
  references that are new with the facet.
- The estate packs lose their product-named subtypes and their platform attributes. Because they
  are unpublished, the move needs no migration guide for adopters, only a changelog entry.
- A setting is tied to a model node by name. The guard (`ERR_SETTING_NAMES_NOTHING`) is what
  keeps a rename from silently orphaning it.
- Deferred past 1.4.0: Compose across sites, Terraform beyond its first cut, a generator for
  file-feed jobs, a stand-in server generated from a contract, jurisdictions that nest, webhooks
  and gRPC, grants that name entities or rows, and hosts and networks.

## Amendments

### Amendment 1 (2026-12-10): call 13 lands in stages

Call 13 is carried out in stages. The config pack's key-manifest and `.keys-axi.toml` generators
now read `secrets.stores` from `.metaobjects/settings.json`. `.env.example` names no store and is
unchanged.

`vault.infisical`, `scope.env` and `@defaultScope` stay registered in the config pack only as a
holdover read by the railway and cloudflare emitters. Plan rows W1 (Railway) and CF (Cloudflare)
remove them.

The settings file gains an optional `secrets.default`, naming the store a developer's tools use
when no environment is named. Naming an undeclared store is `ERR_SETTINGS_UNKNOWN_STORE`.

Plan row D2 likewise left a reduced systems pack (its resource subtypes and the `@engine`,
`@version`, `@managedBy`, `@needs` and `@settings` attributes) that the same two emitters still
read. W1 and CF also remove it, so this record covers both holdovers.

### Amendment 2 (2026-12-13): Railway reads the one deploy model

Plan row W1 is done. The Railway pack generates from `deployment.system`, `deployment.app`,
placement, grants and settings, and registers no vocabulary. `deployment.railway` is retired: a model
that has one is refused by the loader with its replacement and the steps
(`packs/railway/CHANGELOG.md`). Of the holdovers in Amendment 1, `resource.cache` and `@version` went
with it; the rest is read by the Cloudflare emitter alone and goes with plan row CF.

Two facts the old vocabulary held needed no new vocabulary. `@managedBy: external` is a resource whose
product the platform does not run, which its settings already say. App `@settings` is the names
contract, plus `environments.<Env>.variables` in the settings file for what no grant gives an app.
An environment may also name its own store for adopted keys (`environments.<Env>.secrets.adopted`).

### Amendment 3 (2026-12-15): a credential is a node, and its key's name is a setting

Call 12's `@credential` on a role and on `grant.api` was a free-text key name (`keys/LARKSPUR_API_KEY`),
which no loader could check and which held a settings fact in the model. It becomes a typed link.
Core registers `credential.base` (abstract; `@issuerSystem`, a system, and `@issuerOrganization`, an
organization, at most one of them, both set being `ERR_BAD_ATTR_VALUE`, since no argument holds two
kinds of name; `@maxAge`, an ISO 8601 duration, anything else being `ERR_BAD_ATTR_VALUE`; nothing yet
replaces a credential or enforces its age) and `credential.secret`, a child of a system. `credential.keyPair` and
`credential.certificate` are reserved, not registered. `@credential` names a credential of the role's
own system through the reference facet: one of another system is `ERR_CREDENTIAL_OTHER_SYSTEM`, and a
value that resolves to nothing, an old key name included, is `ERR_REF_UNRESOLVED` with a message that
says how to declare one. A credential node never holds a value.

Call 13 is extended to the key's name. The settings file gains `credentials`, keyed by the
credential's fully qualified name, with `key` and `store`. Absent, the key's name is derived,
`<SYSTEM>_<CREDENTIAL>` in upper snake case, and the store is the one for adopted keys. A key for a
credential the model does not declare is `ERR_SETTING_NAMES_NOTHING`, and an undeclared store
`ERR_SETTINGS_UNKNOWN_STORE`. `names.json` keeps its shape and holds the derived name, so it stays
the same under every settings file; every platform emitter reads the setting through `appVariables`.
A role's `@credential` is what it presents to the APIs it calls; it no longer prefixes the names of
the passwords the model generates for the role's logins.

The reference facet gains `within`, so `grant.api @operations` names only operations its API
declares (`ERR_GRANT_OPERATION_UNKNOWN`). The systems vocabulary is labelled experimental in its
type descriptions, in [stability labels](../../docs/features/stability-labels.md) and in the
compatibility policy.

### Amendment 4 (2026-12-15): Cloudflare reads the one deploy model

Plan row CF is done, with wrangler as the file it writes (the captain's ruling of 2026-12-01, not
Terraform). The Cloudflare pack generates from `deployment.system`, `deployment.app`, placement on a
platform whose emitter is `wrangler`, grants and settings, and registers no vocabulary. Retired, each
refused by the loader with its replacement and the steps (`packs/cloudflare/CHANGELOG.md`):
`deployment.worker`, `deployment.pages`, `cloudflare.d1`, `.kv`, `.r2`, `.queue` and `.ratelimit`;
the rest of Amendment 1's holdovers, `resource.database`, `.bucket` and `.keyvalue`, `@engine`,
`@managedBy`, `@needs` and `@settings` (the systems pack is removed); and the config pack's
`vault.infisical` and `scope.env` (call 13 is complete).

A Worker or Pages project, its name, entry module, compatibility date and flags, asset handling and
Pages branch are app settings; the account and deploy token are target settings; a binding is a
resource granted to the app's role and kept in a Cloudflare product, its ids in the provision's
settings. A job runs as a Cron Trigger of the Worker its settings name.

Two facts the old vocabulary held have no home yet. A rate limiting binding's limit and period are
design facts, not installation facts, so settings are the wrong place; and `@extra` held arbitrary
Wrangler keys. Both become hand edits in the generated `wrangler.jsonc`, kept by `meta gen`'s
three-way merge and listed in `unexpressed.md`. Model vocabulary for them is a follow-up held for the
owner.

### Amendment 5 (2026-12-16): the core systems rules

Plan row H2 is done, in TypeScript. The systems provider registers three model rules, which `meta
verify` runs through the hook of call 16(a) and the loader never does: `apis`, `extracts` and
`schedules`, the section 4.2 rules of the round-2 design. Their cases are the `"stage": "verify"`
cases of `fixtures/systems-conformance/`. C# runs the hook and these rules too (plan row H-cs,
`dotnet meta verify`, with the same codes, messages and corpus cases), and so does Java (plan row
H-java, `metaobjects:verify`, which Kotlin shares), Python (plan row H-py, `metaobjects
verify`) and Rust (plan row H-rs, a bare `cargo meta verify`).

- **One provider per API, scoped to the repository's own sources.** `ERR_API_NO_PROVIDER` and
  `ERR_API_TWO_PROVIDERS` judge only an API whose package no dependency owns
  (`MetaRoot.importedPackages`, set by the project-aware load) and that no reference source
  alone declares, and only when the own sources declare a `system.software`. A repository that
  imports another's contract package without its system has no provider in sight, and that is
  correct; a 1.3.0 project that declares APIs and no system (ADR-0066) is unchanged.
- **One carrier.** `ERR_API_NOT_CARRIED`: an `api.eventing` or `api.batch` an own app provides is
  in the `@carries` of exactly one resource of that app's system; the message says none or how
  many. A system that declares no resource is known only by its contract (a stub for a party that
  publishes no metadata) and is not judged.
- **The extract chain.** For a job with `@extracts`: its role, or any role group it reaches over
  `@memberOf` (transitively), holds a grant on the resource the extracted object's source names, and
  for `grant.rdb` one with no schema or the source's schema (`ERR_EXTRACT_NOT_GRANTED`); a
  materialized view it extracts is one such a grant may refresh,
  `maintain: true` or `access: owner` (`WARN_MATVIEW_NEVER_REFRESHED`, advice); every field the
  `@outputRef` of an `operation.export` of a batch API the job provides declares is on the
  extracted object with the same subtype and array-ness (`ERR_EXTRACT_SHAPE_MISMATCH`).
- **The schedule keeps the promise.** `ERR_SCHEDULE_BREAKS_PROMISE` reads `@schedule` with the cron
  reader (moved from the delivery pack into core, which the pack re-exports) and judges calendar
  periods in UTC: each hour, day, ISO week (from Monday) or month must hold a firing, and, for an
  export with `@availableBy`, one at or before that time within the period. An import needs one
  firing per period. A schedule with no one meaning is not judged; the platform packs refuse it.
- **Codes.** The hook takes `ERR_` and `WARN_` codes, so the design's `ADV_MATVIEW_NEVER_REFRESHED`
  ships as `WARN_MATVIEW_NEVER_REFRESHED`, as the delivery pack's advisories did.
- **The adopted key moves to the delivery pack.** Whether a provider is adopted depends on where
  the estate deploys it, and deployments are the delivery pack's vocabulary (ADR-0069). So the
  design's `ADV_ADOPTED_KEY_UNNAMED` is that pack's `residency` rule, `WARN_ADOPTED_KEY_UNNAMED`:
  a deployed app calls an API whose provider's system the model deploys nowhere, and neither its
  `grant.api` nor its role names a `@credential`. It is reported at the role. TypeScript only, like
  the pack.
- **`grant.api @operations`** was already resolved at load by Amendment 3
  (`ERR_GRANT_OPERATION_UNKNOWN`, every port); the systems corpus gains a load case for it.

Since core registers rules, every project's `meta verify` shows the `model-rules` gate row and
loads `.metaobjects/settings.json` when it exists. No vocabulary changes; `metamodelVersion` is
unchanged.

### Amendment 6 (2026-12-16): migrations run as the owner

Plan row P1b is done, in TypeScript (design slice 6, part 2). `meta migrate` connects as the role
holding `grant.rdb @access: owner` on the `resource.rdb` the migrated objects' `source.rdb @resource`
names, on every subcommand that connects, on Postgres.

- **The model names the role, never the secret.** The login is the role's derived name,
  `<system>_<role>`, and its password the environment variable its key derives to,
  `<SYSTEM>_<ROLE>_<RESOURCE>_PASSWORD`, as round 1's section 7.2 set out. The address keeps the
  host, port and database. These derivations moved from the delivery pack into core
  (`roleLoginName`, `roleSecretKey`, `keyVariable` in `@metaobjectsdev/metadata`), since core never
  depends on a pack; the pack re-exports them, so the provisioning step and migrate cannot disagree.
- **Anyone else is refused.** An address naming another login is `ERR_MIGRATE_NOT_OWNER`, before
  connecting, and so is a `session_user` other than the owner after connecting. The administrator is
  not an exception: creating roles is the provisioning step's, which runs first.
- **One run, one login.** Objects in two databases (`ERR_MIGRATE_RESOURCES_MIXED`, when one of
  them has an owner) and two roles owning what one run migrates (`ERR_MIGRATE_OWNER_AMBIGUOUS`) are
  refused; `migrate.scope` splits them. A missing password variable is `ERR_MIGRATE_OWNER_PASSWORD_UNSET`, naming it.
- **Unchanged without a declaration.** A model whose sources name no resource, a resource that grants
  `owner` to nobody, and SQLite and D1 connect as before (round 1's call 3: optional, authoritative
  once declared).

No vocabulary changes; `metamodelVersion` is unchanged.

### Amendment 7 (2026-12-16): `verify --db` compares roles and grants

Plan row P2 is done, in TypeScript (design slice 12; round 1's slice 7b). On Postgres,
`meta verify --db` compares the database's roles, grants, schema owners and `MAINTAIN` with the
model, beside the table check.

- **The same database as migrate.** The `resource.rdb` the verified objects' `source.rdb @resource`
  names, found by the resolution Amendment 6 uses (`migratedResources`). A resource no `grant.rdb`
  names is not judged: optional, authoritative once declared. Two such databases in one run are
  refused (`ERR_VERIFY_ROLES_RESOURCES_MIXED`); `migrate.scope` splits them.
- **The model is read as provisioning writes it.** Roles named `<system>_<role>`, groups without
  login, `@memberOf` memberships, owners of the database and schemas, and per access level the
  schema, table, sequence and default privileges the delivery pack's provisioning SQL grants, with
  `MAINTAIN` for `maintain: true`. A server older than PostgreSQL 17 is a finding when a grant asks
  for `MAINTAIN`.
- **Both directions, read-only.** A privilege the model grants and the database lacks is a finding;
  so is a privilege the database grants beyond the model (to `PUBLIC`, to a role the model does not
  name, or beyond a named role's grants). Nothing is dropped or revoked. Object owners and superusers
  are not judged by access lists. A role the model does not name is reported when it holds a
  privilege on the model's database, schemas, tables or sequences; a role with no privilege there
  cannot affect the store, and the check does not guess ownership of a role from its name.
- **Provisioning revokes PUBLIC on the schemas.** The delivery pack's provisioning SQL adds
  `REVOKE ALL ON SCHEMA <schema> FROM PUBLIC` for every schema of the database (`public` included,
  owned by a grant or not), beside the `REVOKE ALL ON DATABASE` it already writes. A database the
  pack provisions is least-privilege and passes the check, which stays strict.
- **Extensions are left out.** Round 1 listed them, from the settings; no settings key declares them,
  so there is nothing to compare yet.

No vocabulary changes; `metamodelVersion` is unchanged.

### Amendment 8 (2026-12-23): the security rules

The systems provider registers a fourth model rule, `security`, beside `apis`, `extracts` and
`schedules` (Amendment 5). The total is now four model rules, and `meta verify` runs all of them
through the same hook. The rule has four codes:

- **`ERR_CLIENT_STORE_GRANT`** (error): a browser or device client (`app.client`) holds a grant on a
  backing resource, directly or through a `@memberOf` group. A client that holds a store grant can
  reach the store without the API in front of it.
- **`WARN_SERVICE_RUNS_AS_OWNER`** (warning): a running service (`app.service`) runs as a role with
  `grant.rdb @access: owner`, directly or through a `@memberOf` group. Keep `owner` on a migration
  role.
- **`WARN_CREDENTIAL_SHARED`** (warning): one declared credential is presented by two or more
  distinct roles of its system (`role @credential`, `grant.api @credential` or a store grant's
  `@credential`, Amendment 12).
- **`WARN_GRANT_ALL_OPERATIONS`** (warning): a `grant.api` on an API with more than one operation
  omits `@operations`, so it grants every operation.

The rule is read-only. It adds no vocabulary and changes no `metamodelVersion`.

### Amendment 9 (2026-12-25): job triggers, held tokens and the `triggers` rule

Four optional attributes join the core systems vocabulary in `spec/metamodel/systems.json` across
all six ports (TypeScript, C#, Java, Kotlin, Python, Rust), and the systems provider registers a
fifth model rule, `triggers`, beside `apis`, `extracts`, `schedules` and `security`:

- **What starts a job (`app.job`).** Beside `@schedule`, `app.job` gains `@onMessages` (list of
  `resource.queue`, same system, `ERR_TRIGGER_OTHER_SYSTEM`), `@onEvents` (list of
  `operation.event`, any system) and `@onFiles` (list of `resource.objectStore`, same system,
  `ERR_TRIGGER_OTHER_SYSTEM`). A job may declare several and a schedule too. A grant never starts an
  app; a job with none of these and no `@schedule` runs only when someone runs it. No second trigger
  node type is added.
- **The `triggers` model rule (`ERR_TRIGGER_NOT_GRANTED`).** For every trigger on an `app.job`,
  `meta verify` checks that the job's `@runsAs` role (directly or through `@memberOf` groups) holds
  the matching grant: `grant.queue` with `consume` for `@onMessages`, a `grant.api` covering the
  event (or `grant.stream`/`grant.queue` with `consume` on a same-system carrier) for `@onEvents`,
  and `grant.objectStore` with `read`, `readWrite` or `manage` for `@onFiles`.
- **Who holds a token of another system (`role.service @holds`).** A list of `role.token` nodes the
  service role presents. The loader refuses any token whose `@heldBy` does not name the service
  role's system (`ERR_TOKEN_NOT_HELD_BY_SYSTEM`): the token's owning system still decides who holds
  it, and `@heldBy` is never widened to accept a role.
- **`app.service` description correction.** An `app.service` runs continuously and need not listen
  on a network port (a queue worker is still a service).

`metamodelVersion` remains `1.4` (unreleased). Delivery's `runtime.process @healthCommand` joins the
delivery pack in parallel without changing core.

### Amendment 10 (2026-12-26): an app gets a volume through a grant

`resource.volume` was registered with nothing that linked it to an app, so a deploy pack could create
the disk and no app received it. One grant subtype joins the core systems vocabulary in every port:
**`grant.volume`**, on a role, with `@resource` (a `resource.volume` of the role's own system,
`ERR_GRANT_CROSSES_SYSTEM` otherwise) and `@access`, `readWrite` or `read`, both required. Every app
that runs as the role has the volume mounted. No load-error code is new: the reference and attribute
checks already give them, and a browser app whose role holds one is `ERR_CLIENT_STORE_GRANT`.

- **A grant, not a mount on the app.** A grant already means "uses this resource" to the placement,
  residency, names and browser-app rules, so a volume joins them with no special case, and "what may
  this app touch?" keeps one answer. A job's trigger needed its own word (Amendment 9) because
  reading a queue and being started by it are two facts; a volume has no second fact. The cost: two
  apps of which one must not see the disk need a role each, as they do for a database.
- **The path is not in the model.** The app reads it from `<VOLUME>_PATH`, derived from the volume's
  name (ADR-0037 step 0: derivable, so nothing is added). The value differs by target for one model,
  `/mnt/uploads` in a container and a real directory for a program on a host, so each target sets it.
  An image that insists on its own path uses the deploy setting `mountPath` on the volume.
- **`access` has two values.** A mount is read-only or it is not, so there is no `write`, `manage` or
  `owner`. No sub-directory attribute: no model needs one, and an optional one can be added later.
- **A target that cannot attach a disk refuses.** The app would otherwise start without its files, so
  this is an error of that target's generator, not a note.

`metamodelVersion` remains `1.4` (unreleased).

### Amendment 11 (2026-12-27): local time zones on scheduled jobs

A scheduled job can keep a local clock across daylight-saving changes through one optional string
attribute, **`@timeZone`**, on `app.job`, beside `@schedule`, across all ports:

1. **One attribute, absent means UTC.** `@timeZone` holds an IANA zone name (`America/New_York`).
   Absent means UTC, so every existing model keeps its meaning. Putting `CRON_TZ=` inside
   `@schedule` would break the shared five-field cron reader in every language. Backup schedules
   (`backupSchedule`) stay a deploy setting in UTC, not a job attribute.
2. **The loader does not validate the zone name.** Runtime zone databases differ across languages
   and Rust carries none, so a loader check would accept a model in one port and refuse it in
   another. Platform packs enforce what their host supports: the systemd pack checks that the zone
   is a known IANA name in exact case and writes it into `OnCalendar=`; platforms that schedule in
   UTC only (Railway, Cloudflare) refuse any `@timeZone` other than `UTC`.
3. **The promise rule (`ERR_SCHEDULE_BREAKS_PROMISE`).** `@frequency` is still judged on the job's
   own calendar. An export's `@availableBy` is a UTC time, so when a job sets `@timeZone` to
   anything other than `UTC`, `@availableBy` is **not** judged against `@schedule` (doing so would
   require a full IANA zone database in every port's metadata layer). The attribute description and
   changelog state this explicitly so nobody takes a clean verify run as checking `@availableBy`
   across zones.

`metamodelVersion` remains `1.4` (unreleased).

### Amendment 12 (2026-12-27): `@credential` on store grants

The existing `@credential` attribute (Amendment 3) is allowed on the seven store grants —
`grant.rdb`, `grant.keyValue`, `grant.objectStore`, `grant.document`, `grant.search`,
`grant.queue` and `grant.stream` (not `grant.volume` and not `grant.base`) — across all ports,
with the same reference facet (`targetType: "credential"`, `sameSystem: true`,
`wrongSystemCode: "ERR_CREDENTIAL_OTHER_SYSTEM"`) and error codes (`ERR_REF_UNRESOLVED`,
`ERR_REF_WRONG_KIND`, `ERR_CREDENTIAL_OTHER_SYSTEM`) as on `grant.api`. It is written only for
a key the model did not create; the `security` model rule (`WARN_CREDENTIAL_SHARED`) counts a
credential named on a store grant as presented by that role. On a store grant, `@credential` is
a statement for checks and reports and does not yet change the key name an app receives through
`names.json`, `appVariables`, provisioning or the platform packs.

```yaml
- role.service:
    name: worker
    children:
      - grant.rdb:
          resource: db
          access: readWrite
          credential: archiveDbKey
```

`metamodelVersion` remains `1.4` (unreleased).

## Related

- [ADR-0007](ADR-0007-source-v2-paradigm-subtypes-multisource.md) — the source catalog the resource kinds share names
  with.
- [ADR-0030](ADR-0030-declared-api-surface-and-org-tier-boundary.md) and
  [ADR-0066](ADR-0066-business-rules-operations-and-lifecycles.md) — the API vocabulary this
  extends.
- [ADR-0037](ADR-0037-metamodel-vocabulary-expansion-decision-framework.md) — question 4 of the
  test.
- [ADR-0059](ADR-0059-references-resolve-once-after-the-tree.md) — the resolver the facet's
  lookup builds on.
- [ADR-0069](ADR-0069-independent-packs.md) — where the estate vocabulary lives.
- [`spec/metamodel-definitions.md`](../metamodel-definitions.md) — the reference facet.
