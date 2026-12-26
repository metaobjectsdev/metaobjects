# Quillhaven: the estate half

Where Quillhaven's systems run: the `quillhaven-estate` repository of the round-2 design (Part 2),
in the delivery pack's words (ADR-0070, calls 3 to 6). Its systems half, the six repositories of
systems, apps, resources, roles, grants and APIs, is the shared corpus
`fixtures/systems-conformance/quillhaven/`; this half uses the delivery pack's vocabulary, so it
lives with the pack and runs in TypeScript only (ADR-0069).

The files under `estate/` are the design's four files plus `meta.processes.yaml` and `meta.settings.yaml`:

| File | What it says |
|---|---|
| `meta.locations.yaml` | Two jurisdictions (`EU`, `US`), four regions, ten zones, in the company's own words |
| `meta.environments.yaml` | Production, Staging, Preview (ephemeral) and Development |
| `meta.production.yaml` | What runs where in Production: 6 system deployments, 1 app deployment, 14 provisions |
| `meta.lower-environments.yaml` | Staging, Preview and Development: 8 system deployments, single region each, no provision |
| `meta.processes.yaml` | Worker `runtime.process @healthCommand` on `Ledger.paymentsSync` |
| `meta.settings.yaml` | `corvid::wayfinder::Routing` settings group (`tenantId`, `maxStops`, secret `mapsApiKey`) attached to both Wayfinder apps via `@settings` |

## How a runner loads it

The estate repository imports every system package, not only the contracts. A runner loads, as
one model and strict, each `*.yaml` under `fixtures/systems-conformance/quillhaven/repos/<repo>/metaobjects/`
(repositories, then files, in name order) followed by the estate files, with the core
providers, `metaobjects-config` and `metaobjects-delivery`. Each package is loaded once, from the
repository that owns it. The load has no error.

The TypeScript runner is `packs/delivery/typescript/test/quillhaven.test.ts`.
`UPDATE_ESTATE_CONFORMANCE=1` rewrites `expected/verify.json` from the rules instead of comparing
(`packs/delivery/typescript/test/names.test.ts` does the same for the names files below);
review that diff, because it is the contract.

## `expected/verify.json`

What the delivery pack's two model rules say about the unchanged estate:

- `findings`: every finding of the `placement` rule, then of the `residency` rule, in order, as
  `(severity, code, path)`, `path` being the node's package-qualified dotted address. No error,
  and three advisories, `WARN_ACTIVE_ACTIVE_SINGLE_WRITER`, the same three the design's
  prototype found: Parcels' API and indexer in the US and Rates' API each run active-active and
  write to a standby provision, so the writes of the second site cross regions to the writer.
  They are true and intended.
- `derivedProvisions`: the provisions nobody wrote (rule P3), each `(environment, resource,
  location)` as resolution keys, sorted. A resource an app uses from a single region where no
  `provision.resource` of it is kept is provisioned there. There are **55**.
- `addresses`: the address list, **33** entries, sorted: every API an app calls in an
  environment, and where its address comes from. Thirteen leave what the model deploys there, each
  `(environment, app, api, kind, credential)`: six are `adopted`, providers the model deploys
  nowhere (Larkspur's payments API, and Tidewell's customs intake, from Staging and Production;
  the intake from Preview and Development too), with the declared credential the grant presents; seven are
  `borrowed`, a system Preview or Development does not run (Ledger, Rates, Wayfinder), which a
  setting points at a neighbour. Four are in Production and Staging, nine in Preview and
  Development. Twenty are `resolved` — operational calls to a provider the
  model deploys in the environment, each `(environment, app, api, kind, from, rule, reaches)` —
  the nearest-copy rule of the section below.

The round-2 design's text says 46 derived provisions. Its own prototype checker (its appendix), run on its own
Part 2 files, derived 52: the 46 is a stale count. Three more came when the solver was granted its
road graph volume (`grant.volume`): one in Staging and two in Production. Each
deployment in one region derives one entry per resource its apps use: 10 in Development
(Parcels 8, Rates 2), 8 in Preview, 24 in Staging (Parcels in two regions, Rates, Ledger,
Wayfinder) and 13 in Production (Wayfinder in two regions, and the seven Parcels resources of
the EU copy that have no provision node).

## The nearest-copy rule (call 6), adopted into the address list

The design's call 6 proposes which copy of a provider a consumer reaches: the provider's
deployment in the same region, else the one in the same jurisdiction, else the only one; when
more than one is left, the consumer is given an address for each. It asked for the rule to be
tried on this fixture before it is fixed: 19 lookups, 17 resolving to one copy, and 2 left with
several. The rule is now adopted, with the two corrections the trial recommended, and its result
rides in `expected/verify.json`'s `addresses` as `resolved` entries — 20 of the 33, each saying
the region the call is made from, how the copy was chosen (`rule`) and the copies reached
(`reaches`). The trial's file `expected/nearest-copy.json` is gone with the trial.

- **An active-passive provider contributes one copy, its first location.** The two rows the
  trial left with several were Parcels' API in the US calling Ledger, which runs `activePassive`
  in EU.EuWest and EU.EuCentral: the consumer wants one address that follows the failover, not
  two, and the rule decides — `only`, the copy at EU.EuWest, the site that serves.
- **Operational APIs only.** An event is consumed from the stream that carries it, not called at
  an address, so the trial's rows of Ledger reaching Parcels' `ShipmentEvents` do not resolve;
  `api.eventing` and `api.batch` never do.
- **Rates crosses a jurisdiction where the rule says it may.** Parcels' US West region reaches
  Rates' US East copy (same jurisdiction), not its EU copy. That is the intended reading; Rates'
  data is free, so nothing about residency is at stake.
- **An EU caller stays in the EU.** In Production, Parcels' EU site reaches only the EU copies of
  Ledger, Rates and Wayfinder, never the US ones: same region where it can be, same jurisdiction
  otherwise.

## `expected/names.json` and `addresses.md`: the names contract

What `deliveryNames` writes for the estate (the pack README's "Names and addresses" owns the
rules). `expected/names.json` holds, for the four systems the estate deploys (Wayfinder, Ledger,
Parcels, Rates), 21 role names, 17 resources' physical names and 15 apps' variables: every
variable an app reads, a secret one with the key it is kept under and never a value.
`expected/addresses.md` is the 13 adopted-or-borrowed addresses of `expected/verify.json` (the
resolved entries' addresses a platform wires from the provider's own deployment), per
environment, each with the variables it is read under and the settings key that supplies it.

**Setup invariance.** Under each of `setups/{a,b,c}/settings.json`, `deliveryNames` writes
`names.json` byte-identical to `expected/names.json`: the names an app reads do not depend on the
platform, the product or the target, so an app runs under any setup without a rebuild. Only
`addresses.md`'s last column, what that settings file supplies, differs, and is pinned as
`setups/<setup>/addresses.md`. Setup A gives all 13 an address or a borrow; B and C supply the four of Production and
Staging and leave the nine of Preview and Development unset.

The test also refuses a clash: a Parcels role `label_worker` beside `labelWorker` would share
the name `parcels_label_worker`, and `namesContract` throws `ERR_NAMES_CLASH` naming both.

## `expected/provisioning/<database>.sql`: the provisioning scripts

What `provisioningSql` writes for the estate (the pack README's "Provisioning SQL" owns the
rules): one script for each of the four relational databases the estate deploys,
`ledger_db`, `parcels_db`, `rates_db` and `wayfinder_db`, with the names of `expected/names.json`.
Ledger's has the design's two schemas, and the `settlements` role's `maintain: true` as
`MAINTAIN`; Parcels' has the `support` group and `dana`, its member; Rates and Wayfinder name no
schema, so theirs grant on `public`.

`packs/delivery/typescript/test/provisioning-postgres.test.ts` runs them on PostgreSQL 18 in a
throwaway container (tmpfs data, durability off, no published port, removed at the end), as the
design's Part 6 did, once as the superuser and once, in a second container, as a non-superuser
administrator with `CREATEROLE` and `CREATEDB`: every script, then a migration as each
database's owner that creates tables and a materialized view, then every script again. The catalogs (roles, memberships,
databases, schemas, table ACLs, default privileges) are the same before and after the second
run. Then each role is probed, connected as itself (a group through `SET ROLE`): one thing its
grants allow succeeds and one they do not is refused, 35 probes in each container. On PostgreSQL 16 the
Ledger script refuses the server and creates nothing; Rates', which maintains nothing, runs. With
no Docker the file is skipped and says so.

## What an app uses

A deployment binds to the provisions of the resources its apps use (rule P6): every resource the
app's `@runsAs` role holds a grant on (`grant.api` names an API, not a resource), and every
resource of the app's own system that `@carries` an API the app `@provides`.

## The placement rules

From the round-2 design's section 1.5 and round 3's section 3.2. All are model rules of the
delivery pack, reported by `meta verify` at `error`; none is a load error.

| Rule | Code |
|---|---|
| P1. A deployment over more than one region states `@mode` | `ERR_DEPLOYMENT_MODE_UNDECLARED` |
| P2. One app is deployed at most once per region per environment; a `deployment.app` replaces its system's deployment for that app in the regions they share | `ERR_DEPLOYMENT_OVERLAP` |
| P3. A resource used from one region with no provision node is provisioned there | derived, `derivedProvisions` |
| P4. A provision over more than one region states `@replication`; a resource used from a deployment over more than one region has a provision there | `ERR_REPLICATION_UNDECLARED` |
| P5. `multiWriter` states `@consistency` | `ERR_CONSISTENCY_UNDECLARED` |
| P6. A deployment binds to at most one provision of each resource it uses that shares a region with it | `ERR_PROVISION_AMBIGUOUS` |
| P9. A `deployment.app` does not make a job `activeActive` | `ERR_JOB_ACTIVE_ACTIVE` |
| P11. `multiWriter` with `strong` has at least three separate sites, counted from the copies (regions when they span regions, zones when they are in one); a `@witness` adds one site only when it is separate: outside every copy region, or for copies in one region, in another region or a zone they do not hold | `ERR_STRONG_QUORUM` |
| A `@witness` only with `multiWriter` and `strong` | `ERR_WITNESS_WITHOUT_STRONG` |
| A `@witness` of a provision over several regions sits in a region that holds no copy | `ERR_WITNESS_NOT_SEPARATE` |

P11 counts sites from the copies and the witness as one vote at most. This corrects the round-3
design's counting, which chose regions or zones from the copies and the witness together and
counted a region witness as every zone of its region.

Three cases pin it: `strong-agreement-across-two-zones-with-a-witness-in-another-region` (two
zones and a witness in another region pass), `strong-agreement-in-one-region-with-a-witness-in-another`
(adding a witness never breaks a quorum) and `one-copy-and-a-witness-in-its-own-region` (one copy
and a witness of its own region is two sites at most, `ERR_STRONG_QUORUM`).

## The residency rules

From the round-2 design's sections 1.5 and 4.2 and round 3's ruling (rec 9, deferred) that 1.4.0
refuses two jurisdictions that share a country. The `residency` model rule of the delivery pack;
errors fail `meta verify`, advisories (`warn`) do not.

| Rule | Code |
|---|---|
| Two jurisdictions share no country | `ERR_JURISDICTIONS_SHARE_COUNTRY` |
| P7. Every copy of a confined resource's provision, its `@witness` included, lies in one jurisdiction | `ERR_RESIDENCY_SPLIT` |
| P8. A deployment bound to a confined provision runs inside its jurisdiction; skipped where P6 or P7 already reports | `ERR_RESIDENCY_REACHED_FROM_OUTSIDE` |
| P10. An `activeActive` app (not a job) writes to a `standby` provision | `WARN_ACTIVE_ACTIVE_SINGLE_WRITER` |
| A written provision no deployment binds to | `WARN_PROVISION_UNUSED` |
| A deployment in one region states `@mode` | `WARN_DEPLOYMENT_MODE_WITHOUT_REGIONS` |
| A deployed app calls an API whose provider the estate deploys nowhere, and neither its grant nor its role names a credential | `WARN_ADOPTED_KEY_UNNAMED` |

`WARN_ADOPTED_KEY_UNNAMED` is listed in the design's section 4.2 among the core rules; whether a
provider is adopted depends on where the estate deploys it, so it lives here (ADR-0070
Amendment 5). Its case, `an-adopted-key-with-no-name`, takes the credential off Ledger's grant on
Larkspur's `PaymentsApi`, the design's own example. The finding is reported at the role, since a
grant has no name.

The design calls the advisories `ADV_*` and the last one `ERR_DEPLOYMENT_MODE_WITHOUT_REGIONS`,
while recommending it ship as advice. The rule hook's codes are `ERR_` or `WARN_`, so they are
`WARN_*` here.

As the design found, the rules interact: moving a provision to test P8 trips P7, so the P8
cases move the deployment instead.

## `cases.json`

One change to the estate's files per case, applied in memory, and every finding it raises:

```jsonc
{ "cases": [ {
  "name": "…",                    // kebab-case, the contract
  "about": "…",                   // prose
  "stage": "verify",              // every case here is a meta verify case
  "rules": ["placement", "residency"],  // OPTIONAL: the model rules whose findings it pins; placement when absent
  "changes": [ … ],               // applied in order
  "expectError": "ERR_*",         // OPTIONAL: the code the case is about (a WARN_* on an advisory case); absent on a case that must pass
  "expectFindings": [ { "severity": "error", "code": "ERR_*", "path": "quillhaven::estate::…" } ]   // every finding of its rules, in order
} ] }
```

A change names a `file` under this directory (`estate/meta.production.yaml`) and a `node` as the
steps from the document root, each `type.subType:name`, or `type.subType#n` for the n-th (from 0)
child with that key, for the unnamed (a grant). The operations are `set` (`attr`,
`value`), `unset` (`attr`), `removeNode`, and `addChild` (`child`, one `{ "type.subType": { … } }`
entry; `node: []` adds it at the document root). Attributes are in the YAML authoring form, with
no `@`. A runner writes an edited file back as JSON text, which every YAML reader accepts.

A case without `rules` pins the placement findings as `(code, path)`, every one an error. A case
naming `rules` pins `(severity, code, path)` of every finding of those rules, the base's three
advisories included, since a change can remove one as well as add one.

A case pins every finding because one change can trip a second rule: giving the solver job two
regions also leaves Wayfinder's database used from two regions with no provision.

## `setups/`: the same estate under three settings files

The round-2 design deploys the one estate three ways (its Part 3): setup A on Amazon alone,
setup B across Amazon, Railway and two data centres, setup C in four data centres, two labs and a
laptop. `setups/{a,b,c}/settings.json` are its three settings files, unchanged and byte-equal to
the sdk's settings fixtures (`server/typescript/packages/sdk/test/fixtures/settings/`), which a test
holds them to. They are read as `.metaobjects/settings.json` is (ADR-0070), and the delivery
pack's `settings` model rule checks them against the model. The TypeScript runner is
`packs/delivery/typescript/test/settings.test.ts`; it reports the placement rules' findings
first, then the settings rules'.

### The settings rules

The rules, their codes and the order they report in are in [`packs/delivery/README.md`](../../README.md#settings-rules),
which owns them. The corpus shows them in use: setup B's one advisory, `WARN_TARGET_NO_ZONES`,
and the `rates-db` cases below.

`resources.<pkg::System.resource>.product` (fault 6) is a layer of the sdk resolver above the platform's
`resourceDefaults` and below the environment's. What a product can do is the table in
`packs/delivery/typescript/src/products.ts`.

**Not here.** `ERR_ADDRESS_UNSET` reads the residency rules' address list and is not built yet,
so the seven address advisories the design gives setups B and C are not in `expected.json`. A target's
`logsCountry` is likewise a residency question (it matters only for confined data). Round 3 overrides
round 2 on `rates-db`: on default products every setup refuses it, because Aurora PostgreSQL does
not agree strongly between writers. Setups A and B pass once `aurora-dsql` is chosen for that resource.

### `setups/expected.json`

Every finding (`severity`, `code`, `at`) for the unchanged estate under each setup. `at` is the
node's address, or the settings key as a JSON Pointer. A and C raise nothing; B raises
`WARN_TARGET_NO_ZONES` once, for the solver job's zone on Railway. No setup raises an error.

### `setups/cases.json`

```jsonc
{ "cases": [ {
  "name": "…",
  "about": "…",
  "changes": [ … ],                 // OPTIONAL: changes to the estate's files, as in cases.json
  "settings": [ { "op": "set", "pointer": "/resources/…", "value": … }, { "op": "unset", "pointer": "…" } ],  // OPTIONAL
  "expectError": "ERR_*",           // the code the case is about
  "expect": { "a": [ { "severity": "error", "code": "ERR_*", "at": "…" } ], "b": [ … ] }   // per setup it runs under, every finding in order
} ] }
```

A settings change is a JSON Pointer into that setup's file: `set` makes the objects it walks
through and appends to an array at `-`; `unset` removes a key or an array entry. The proving case
is `strong-writers-refuse-on-the-default-products`: `rates-db` made `multiWriter` and `strong`
with a witness refuses with `ERR_PRODUCT_CANNOT` in all three setups, and
`a-product-chosen-for-one-resource` passes it in A and B with `aurora-dsql` and its advisory.
`UPDATE_ESTATE_CONFORMANCE=1` rewrites `setups/expected.json`; the cases are written by hand.
