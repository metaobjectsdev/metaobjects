# delivery pack

`metaobjects-delivery`, version 0.2.0, **stable**. An independent pack
([ADR-0069](../../spec/decisions/ADR-0069-independent-packs.md)). Requires core only: systems,
apps and resources are core vocabulary (ADR-0070).

**Install.** `npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/pack-delivery`. Add the pack of your platform to it:
`pack-compose`, `pack-systemd`, `pack-railway` or `pack-cloudflare`. Generating needs
Node.js, whatever language your app is written in; what it writes does not. Start with
[Generate a deployment](../../docs/features/deployments.md), a complete example.

It answers: **where do systems and apps run, and how are their copies arranged?** Facts true in
every environment sit under the app (how it is built, how its process runs). The estate words
(ADR-0070, calls 3 to 6) say where each system or app runs and how a resource's copies relate,
in the company's own words. They name no platform, product, size, count, host name or
identifier: those are settings ([docs/features/settings.md](../../docs/features/settings.md)),
keyed by the node's name.

## Vocabulary

| Node | Where | What it is | Attributes |
|---|---|---|---|
| `location.jurisdiction` | document root | A legal boundary data may be confined to (`EU`) | `@countries` (ISO 3166-1 alpha-2, required) |
| `location.region` | under a jurisdiction | An area one disaster does not take two of (`EU.EuWest`) | none |
| `location.zone` | under a region | One failure domain: a building, a power feed (`EU.EuWest.a`) | none |
| `environment.stage` | document root | A named environment: Production, Staging, a pull-request preview, a developer's copy | `@owner` (an organization, required), `@purpose` (`production`, `staging`, `test`, `development`, required), `@lifespan` (`standing`, the default, or `ephemeral`) |
| `deployment.system` | document root | Every app of a system runs in an environment at these locations | `@system`, `@environment`, `@locations` (required), `@mode` |
| `deployment.app` | document root | One app runs apart from its system's deployment | `@app`, `@environment`, `@locations` (required), `@mode` |
| `provision.resource` | document root | A resource kept in more than one region, and how its copies relate | `@resource`, `@environment`, `@locations` (required), `@replication`, `@consistency`, `@witness` |
| `build.dockerfile` | under an `app.*`, at most one build | Built as an image from a Dockerfile | `@path`, `@context`, `@watchInclude`, `@watchExclude` |
| `build.command` | under an `app.*` | Built by a command the platform's builder runs | `@command`, `@watchInclude`, `@watchExclude` |
| `build.static` | under an `app.*` | A directory of files served as they are | `@directory`, `@command`, `@watchInclude`, `@watchExclude` |
| `runtime.process` | under an `app.*` | How one of its processes runs | `@command`, `@port`, `@healthPath`, `@healthCommand`, `@healthTimeoutSeconds`, `@drainSeconds`, `@restart` (`always`, `onFailure`, `never`), `@pausable` |
| `value.literal` | under a platform deployment | A setting's fixed value there | `@setting`, `@literal` |
| `value.ref` | under a platform deployment | A setting's value produced by another node at deploy time | `@setting`, `@producedBy`, `@output`, `@path` |

- **Jurisdictions do not nest.** A region belongs to exactly one jurisdiction, and a
  jurisdiction holds only regions (`ERR_CHILD_NOT_ALLOWED` otherwise): `residency: confined`
  says "one jurisdiction" and not which level.
- **`@locations`** names regions or zones. A region means all of its zones. The order matters
  when one site leads: under `activePassive` the first serves, under `standby` the first accepts
  writes.
- **`@mode`** is `activeActive` (every site serves) or `activePassive` (the first serves, the rest
  take over). **`@replication`** is `none`, `standby` or `multiWriter`; **`@consistency`**
  (`strong` or `eventual`) goes with `multiWriter`. None of them defaults: a deployment or
  resource in more than one region states them. The rules that require them, and the rest of
  placement, are `meta verify` rules over the estate, not load errors (below).
- **`@witness`** names a region or zone that votes and serves no reads or writes: the third site
  that strong agreement between writers needs when the copies are at two. Only with
  `multiWriter` and `strong`.
- **A provision node is written only for more than one region.** A resource used from one region
  is provisioned there with no node.
- **`@healthCommand`** is a list of strings (command and arguments) that exits 0 when a process
  with no port is ready (`["worker", "--check"]`). A process may declare `@healthPath` or
  `@healthCommand`, not both (`ERR_DELIVERY_HEALTH_CONFLICT`), and `@healthCommand` must be a
  non-empty list whose first entry is non-empty, with no line break or other control character in
  any entry (`ERR_BAD_ATTR_VALUE`). Compose writes it as the
  container's `healthcheck` and waits for Docker's health status; systemd runs it in its health
  step; Railway and Cloudflare note it in `unexpressed.md`.
- **`@pausable`** marks a process that can wait while the rest of the app runs, such as a worker or a
  nightly job. `control.sh pause` of a deploy pack stops the marked processes and the timers of marked jobs,
  and `resume` starts them on the current release. A deploy, a rollback and a reboot keep the pause. A run
  missed during a pause is not made up, and a queue is left alone. The mark names no platform: a host that
  cannot hold a pause says so and does not exit 0. systemd and Compose hold one, Cloudflare holds the delivery
  of a queue, and Railway holds none.
- **Environments.** "Local" is gone: a developer's laptop is a target the `development`
  environment is placed on by a setting.

The `build.*` subtypes extend core's `build.base` (metamodel 1.4); core also registers
`build.image`, an image built elsewhere. A build and a runtime process are the same in every
environment and name no platform, so they stay with the app. `deployment.base` is abstract: an
authored `deployment.base` fails to load (`ERR_ABSTRACT_SUBTYPE_AUTHORED`). It holds
`@environment`, which every deployment kind shares.

**Platform deployments are retired.** ADR-0070 retired the platform packs' own deployment subtypes
(`deployment.railway`, then `deployment.worker` and `deployment.pages`) in favour of
`deployment.system` and `deployment.app` with the platform as a setting: a value that differs per
environment is a setting, and an address is derived. A `deployment.system` or `deployment.app` holds no
`value.*`, and since plan row CF no registered deployment subtype does. The full definition is
[`metamodel/delivery.json`](metamodel/delivery.json).

## References

Every reference is declared with the reference facet
([spec/metamodel-definitions.md](../../spec/metamodel-definitions.md)) and resolved by the
loader, and raises `ERR_DELIVERY_UNRESOLVED_REF` when it names nothing or the wrong kind of node:

- `@system` names a `system.*`, and `@app` an `app.*` as `System.app` (`pkg::System.app` from
  another package). A deployment sits at the document root, in no system, so an app or resource
  is always written `System.child`.
- `@resource` names a `resource.*` as `System.resource`.
- `@environment` names an `environment.*`; `@owner` an `organization.*` (a unit as
  `Company.Unit`).
- `@locations` names a `location.region` or `location.zone` (`EU.EuWest`, `EU.EuWest.a`); a
  jurisdiction is refused.
- `value.ref`'s `@producedBy` names a `resource.*` or `app.*` the same way, and `@output` says which
  of its values (`url`, `host`, `port`, `user`, `password`, `privateUrl`, `publicUrl`), for a
  platform generator to map.

A jurisdiction's `@countries` are two upper-case letters each (`ERR_BAD_ATTR_VALUE`). A platform
pack holds its deployments' `@app` to the same rule by passing `validateDeployment` as its
subtype's validator. `@setting` (`Group.field` of an `object.settings`) is a name only: this pack's
model rules do not need the config pack. The `app @settings` link and its variables are read through
`@metaobjectsdev/pack-config`, a runtime dependency of this package.

## Uniqueness

- A platform deployment holds at most one `value.*` per `@setting` (`ERR_DELIVERY_DUPLICATE_SETTING`). An estate
  overlay that overrides a value has to reuse the value node's name so the overlay merges it; a
  second, differently named value for the same setting is an error.
- A model holds at most one platform deployment per (`@app`, `@environment`), compared as resolved
  nodes, so `Game.server` and `acme::game::Game.server` collide (`ERR_DELIVERY_DUPLICATE_DEPLOYMENT`).
  Where a `deployment.app` overlaps a `deployment.system` is a placement rule, not a load error.

A `value.ref` asks only for an output its producer has (`ERR_DELIVERY_UNSUPPORTED_OUTPUT`): `@path`
extends a URL output only (`url`, `privateUrl`, `publicUrl`); an app produces `host`, `port`,
`privateUrl` and `publicUrl`, and `port` and `privateUrl` need a process that declares `@port`. A
resource's outputs depend on its engine and are left to the platform pack.

## Placement rules

The provider registers one model rule, `placement`, which `meta verify` runs over the loaded
model (the loader never does, so a model that breaks one still loads). Its rules are P1 to P6, P9
and P11 of ADR-0070 (the round-2 design's section 1.5, round 3's section 3.2), each an error:

| Rule | Code |
|---|---|
| P1. A deployment over more than one region states `@mode` | `ERR_DEPLOYMENT_MODE_UNDECLARED` |
| P2. One app is deployed at most once per region per environment. A `deployment.app` replaces its system's deployment for that app in the regions they share | `ERR_DEPLOYMENT_OVERLAP` |
| P4. A provision over more than one region states `@replication`, and a resource used from a deployment over more than one region has a provision there | `ERR_REPLICATION_UNDECLARED` |
| P5. `multiWriter` states `@consistency` | `ERR_CONSISTENCY_UNDECLARED` |
| P6. A deployment binds to at most one provision of each resource it uses that shares a region with it | `ERR_PROVISION_AMBIGUOUS` |
| P9. A `deployment.app` does not make a job `activeActive`: it would run twice | `ERR_JOB_ACTIVE_ACTIVE` |
| P11. `multiWriter` with `strong` has at least three separate sites, counted from the copies (regions when they span regions, zones when they are in one); a `@witness` adds one site only when it is separate: outside every copy region, or for copies in one region, in another region or a zone they do not hold | `ERR_STRONG_QUORUM` |
| A `@witness` only with `multiWriter` and `strong` | `ERR_WITNESS_WITHOUT_STRONG` |
| A `@witness` of a provision over several regions sits in a region that holds no copy | `ERR_WITNESS_NOT_SEPARATE` |

P11 counts sites from the copies and the witness as one vote at most. This corrects the round-3
design's counting, which chose regions or zones from the copies and the witness together and
counted a region witness as every zone of its region.

**A grant counts by whose resource it names, not by which role carries it:**

- *Used here* (`usesOf`): every resource of the app's own system it has a grant on, through its own
  `@runsAs` role, any `@memberOf` group it belongs to, or a token of its own system, plus what carries an API it `@provides`. Everything
  that creates, binds, derives or places reads this and nothing else (`keptOf`, placement's
  provision checks and `derivedProvisions`, Cloudflare's `Planner.bind()` and `queueGrants`, and
  the Compose, systemd and Railway packs).
- *Reached in another system*: grants of held tokens on that system's resources, and the APIs the
  app calls (`appGrants` and `calls`). Read only by the checks on where data may go and what is in
  use (residency against every copy the resource has in that environment, written or derived; the
  unused-provision and single-writer advice; the address list) and by the names of the held token's
  variables.
- The owner creates and places its own resources. A resource only tokens reach needs a written
  `provision.resource` in each environment where owner and holder are both deployed; without one
  `residency` refuses it (`ERR_TOKEN_RESOURCE_UNPROVISIONED`), naming the resource, the holder and
  what to write. When the owner is not deployed in that environment, there is no finding. The
  holder only gets variables.

P3 writes nothing: a resource used from one region with no provision node is provisioned there, and
`derivedProvisions(root)` lists those, once per (environment, resource, region). In an
active-active system deployment a job runs at the first location only. `placementFindings(root)`
returns the findings without `meta verify`.

## Residency rules and the address list

A second model rule, `residency`, runs after `placement` over the same placements. Its errors
fail `meta verify`; its advice (`warn`) never does.

| Rule | Code |
|---|---|
| Two jurisdictions share no country. Whether one jurisdiction lies within another is not settled in 1.4.0, so an overlap is refused and the meaning stays free | `ERR_JURISDICTIONS_SHARE_COUNTRY` |
| P7. Every copy of a confined resource's provision, its `@witness` included, lies in one jurisdiction | `ERR_RESIDENCY_SPLIT` |
| P8. A deployment bound to a confined provision runs inside that provision's jurisdiction (including cross-system resources reached through `@holds`, judged against every written and derived copy in the environment) | `ERR_RESIDENCY_REACHED_FROM_OUTSIDE` |
| A resource reached only through held tokens has no `provision.resource` in an environment where both its owner and a holder are deployed | `ERR_TOKEN_RESOURCE_UNPROVISIONED` |
| P10. An `activeActive` app, not a job, writes to a `standby` provision: writes from the other sites cross regions to the writer (advice) | `WARN_ACTIVE_ACTIVE_SINGLE_WRITER` |
| A written provision that no deployment binds to (advice) | `WARN_PROVISION_UNUSED` |
| A deployment in one region that states `@mode` (advice: a base node may state the mode for children that span regions) | `WARN_DEPLOYMENT_MODE_WITHOUT_REGIONS` |
| A deployed app calls an API whose provider the model deploys nowhere (an adopted key, handed to us), and neither its `grant.api` nor its role names a `@credential`, so nothing says which key to look up (advice, reported at the role) | `WARN_ADOPTED_KEY_UNNAMED` |

The design names the advisories `ADV_*`; the rule hook's codes are `ERR_` or `WARN_`, so
they ship as `WARN_*`. P8 judges a binding to exactly one provision: an ambiguous binding is
P6's, and a split provision is P7's, so neither is reported twice. An app writes to a resource
when its grant's `@access` is `owner`, `readWrite`, `write`, `manage` or `publish`, or when the
resource carries an API the app provides.

`addressList(root)` is the address list of the design's section 1.6, with the nearest-copy rule
of the design's call 6 adopted into it: every API an app calls (`grant.api` on its `@runsAs` role
or on a `role.token` that role `@holds`) in an environment, and where the address it calls with
comes from. A provider the model does not deploy in the
environment is `adopted` (its address and key are handed in; the declared credential the grant
presents, its own `@credential` or its role's, says which key) or `borrowed` (it runs in another environment that this one points at), and each such entry
needs an address, and usually a key, in that environment's settings. A provider it deploys there
is `resolved` — for operational APIs only, because an event is consumed from the stream that
carries it, not called at an address — by the nearest-copy rule: the copy in the same region
(`sameRegion`), else the one in the same jurisdiction (`sameJurisdiction`), else the only one
(`only`); when several remain, each (`several`). An active-passive provider counts as one copy,
its first location, because its address follows the failover; a resolved entry says the region
the call is made from and the copies reached (`deployment@region`). `residencyFindings(root)`
returns the findings without `meta verify`.

The whole Quillhaven estate is the corpus [`fixtures/quillhaven/`](fixtures/quillhaven/README.md):
its base raises no error and three advisories, derives 55 provisions, 13 addresses the settings
must supply and 20 calls the nearest-copy rule resolves, and each of its cases raises its code.

## Settings rules

The provider registers a third model rule, `settings`, after `residency`, which reads the model and the project's
deploy settings (`.metaobjects/settings.json` and what it extends, ADR-0070 calls 5 and 13). Only
the Node `meta verify` reads settings: it loads them when some provider registers a model rule and
hands them to every rule as `context.settings`; a settings file that does not load fails the gate
with its `ERR_SETTINGS_*` code. A project with no settings file gets none of these rules. Each is
an error unless marked advisory:

| Rule | Code |
|---|---|
| Every settings key names a node the model holds (an environment, app, resource, provision, API, jurisdiction, credential, concrete `object.settings` field under `environments.<Env>.settings`, or a placement rule's location, environment or system; including top-level `apps`, `environments.<Env>.resources` and `environments.<Env>.paths`). Settings are keyed by name, so a rename would otherwise orphan them silently | `ERR_SETTING_NAMES_NOTHING` |
| Every location a deployment or provision names (its witness included) is placed on a target for its environment and system, and a zone it names is a zone of that target | `ERR_LOCATION_UNPLACED` |
| The narrowest matching placement rules agree on the target | `ERR_PLACEMENT_AMBIGUOUS` |
| A zone placed on a target with no zones runs in the region (advisory) | `WARN_TARGET_NO_ZONES` |
| Two regions of one deployment or provision are placed on two targets, outside development and test (one laptop may serve every region) | `ERR_REGIONS_SHARE_TARGET` |
| A target's country is one of its location's jurisdiction's countries; `any` only for development and test | `ERR_TARGET_OUTSIDE_JURISDICTION` |
| Every kind of resource used on a platform has a product. A `resource.volume` needs none: without one it is the target's own disk | `ERR_PRODUCT_UNSET` |
| The product can do what the provision asks: strong agreement between writers within a region or across regions, or a standby in another region. A volume with no product is one plain disk, which does not replicate | `ERR_PRODUCT_CANNOT` |
| The product speaks the protocol a `binding.messaging` of an API the resource carries pins | `ERR_PRODUCT_PROTOCOL_MISMATCH` |
| What the product gives up to offer what it offers (advisory) | `WARN_PRODUCT_LIMITATION` |
| No plain value in `environments.<Env>.settings` or `environments.<Env>.variables.<app>` for a secret variable (a secret output derived from the app's grants, or a `@secret` field of an `object.settings`) | `ERR_SECRET_VALUE_IN_SETTINGS` |
| Every value in `environments.<Env>.settings` (and any per-app override in `environments.<Env>.variables.<app>` for a linked setting) matches the setting field's subtype and validators (including group-level cross-field validators) | `ERR_SETTING_INVALID_VALUE` |
| A volume's `mountPath` is an absolute path below the root, with no slash at the end, no empty, `.` or `..` part, and no space, comma or colon; two volumes of one app are on two paths (one inside another is allowed) | `ERR_SETTING_INVALID_VALUE` |
| Apps that share one copy of a volume with no product are on one target, since each target keeps a disk of its own. When separate copies are meant, a `provision.resource` with `replication: none` lists each location | `ERR_VOLUME_SPLIT` |
| Every `@required` non-secret setting with no `@default` of a group named by `app @settings` has a value in every environment where the app is deployed (refused naming the exact key `environments.<Env>.settings["pkg::Group.field"]` to add) | `ERR_SETTING_REQUIRED` |
| Two sources giving one variable name for one app (grants, API calls, `app @settings` groups, release variables, or `environments.<Env>.variables.<app>` against a grant/API/release variable) are refused, naming both | `ERR_NAMES_CLASH` |
| An app in a `production` environment runs its image by a `tag` and gives no `digest`: a tag can be moved to another image (advice; an error where `requireImageDigest` is set). Only which key is given counts, never what the tag looks like | `WARN_IMAGE_NOT_PINNED` |
| Every target in use has a store for generated credentials; a model that presents a declared credential (`@credential` on a role or grant) or holds a cross-system token (`role.service @holds`) with secret outputs names a store for it: its own (the `store` in its `credentials` setting entry) or the one for adopted keys | `ERR_SECRET_STORE_UNSET` |
| A key in an open settings block is read by no installed generator (advisory: names the file, the key and the nearest known key; each pack declares the keys it reads on `Generator.settingsKeys`) | `WARN_SETTING_UNREAD` |

Placement rules are compared on what they name: an environment beats a system, which beats a
purpose; then a zone beats its region, which beats no location. What a product can do is the
`PRODUCTS` table (`src/products.ts`), from the designs' research; a product it does not list
offers nothing beyond one plain copy, so asking it for more refuses. A product for one resource is
`resources.<pkg::System.resource>.product` in the settings, keyed by the full address (the resolver
reads it by that; a key without the package names nothing). `settingsFindings(root, settings)`
returns the findings without `meta verify`.

The address rule (`ERR_ADDRESS_UNSET`, which will read the adopted and borrowed entries of the residency rules' `addressList`) and a
target's `logsCountry` are not here yet. The corpus is [`fixtures/quillhaven/setups/`](fixtures/quillhaven/README.md): the design's
three settings files pass the unchanged estate (setup B with one zone advisory), and each case
raises its code.

## Names and addresses

`deliveryNames(root, settings?)` writes two files for an estate (round 2 design slice 7, round 1
section 6.1): `names.json`, the names every app reads, and `addresses.md`, every address the
settings must supply. Each platform's emitter wires values to these names with its own mechanism;
the names themselves come from the model alone, so an app built once runs under any setup. The
settings only fill `addresses.md`'s last column, and `names.json` is the same bytes under every
settings file (the corpus holds it to that across setups A, B and C).

`namesContract(root)` is what `names.json` holds, for every system the model deploys in some
environment:

| Part | Name |
|---|---|
| A role (any kind) | `<system>_<role>` in snake case: `parcels_label_worker`. A product's user, login or group |
| `resource.rdb`, `.document` | database `<system>_<resource>`; the rdb's schemas (declared on it or named by a grant), the document store's collections |
| `resource.objectStore` | bucket `<system>-<resource>` in kebab case |
| `resource.queue` | queue `<system>-<resource>`, and `<queue>-dead-letter` when `@deadLetter` |
| `resource.stream` | a topic `<system>.<event>` per `operation.event` of each eventing API it `@carries`; a consumer group `<system>.<app>` per app whose role consumes it (a `grant.stream` with `consume`, or a `grant.api` on an API it carries, from any system; `<system>.<role>` only for a consuming role no app runs as, such as an external token). An app's `consumerGroup` setting overrides the derived name |
| `resource.search`, `.keyValue`, `.volume` | the indexes `<system>-<index>` its grants name; the key prefixes its grants name; volume `<system>-<resource>` |
| An app's variables | per resource it uses (its role's grants, directly or through `@memberOf` groups, and what carries an API it provides): `<RESOURCE>_<OUTPUT>`, the outputs by kind below; per API its role holds a `grant.api` on (directly or through `@memberOf` groups): `<API>_ADDRESS`, `<API>_CREDENTIAL`, and for an eventing API `<API>_GROUP`; per cross-system `role.token` its role `@holds` (including its `@memberOf` groups): `<TOKEN_SYSTEM>_<RESOURCE>_<OUTPUT>` and `<API>_ADDRESS` / `<API>_CREDENTIAL` (with the token's login and derived secret keys marked `keySource: "adopted"`); per settings group it names via `app @settings` (config pack): every field under the config pack's derived name (`@envName` or `<GROUP>_<FIELD>`), with `@default` as its default `value`, `@secret` as an `adopted` key under that name, and `@phase: build` marked `"phase": "build"` |

| Kind | Outputs |
|---|---|
| `rdb`, `document` | `HOST`, `PORT`, `NAME`, `USERNAME`, `PASSWORD` (for `rdb` with `product: "sqlite"`, `appVariables` keeps only `NAME`, dropping `HOST`, `PORT`, `USERNAME` and `PASSWORD`) |
| `keyValue`, `search`, `stream` | `HOST`, `PORT`, `USERNAME`, `PASSWORD`; a consuming stream adds `GROUP` |
| `objectStore` | `ENDPOINT`, `BUCKET`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY` |
| `queue` | `HOST`, `PORT`, `NAME`, `USERNAME`, `PASSWORD` |
| `volume` | `PATH` (no value: each target sets it, see [Volumes](#volumes)) |

A variable whose default value comes from the model (a database, bucket or queue name, a role's
name as the username, a consumer group) carries it as `value`; the others are wired per platform.
**`value` is the default name**: an emitter may qualify or override it per environment (for example
through a resource's `name` setting or an app's `consumerGroup` setting), and **an app reads the
variable, never the literal**. **An emitter may leave a login or secret variable unset where the
platform supplies the identity** (such as an IAM role), and then says so in its notes. `names.json`
itself stays the same bytes under every settings file. A secret variable (a password, a secret
access key, an API credential) carries no value, only `key`, the name it is kept under in the key
store, and `keySource`: `generated`, named `<SYSTEM>_<ROLE>_<RESOURCE or API>_<OUTPUT>` (`PARCELS_API_DB_PASSWORD`;
`<SYSTEM>_<RESOURCE>_<OUTPUT>` when no role reads it), or `adopted`, when the call presents a
declared credential (a `credential.secret` node, named by the `grant.api`'s `@credential`, else
its role's) or a cross-system `role.token` held via `@holds`. For a declared credential,
`names.json` holds its derived key name, `<SYSTEM>_<CREDENTIAL>` (`LEDGER_LARKSPUR_API_KEY`),
the same under every settings file; the settings' `credentials.<pkg::System.credential>` may keep
it under another name and in another store, and every platform emitter reads that through
`appVariables`. For a held `role.token`, the token's owning system generates the secret in its
own generated store and hands the key over: a person copies that key into the holding system's
adopted store (`keySource: "adopted"`). A doctor reports a missing adopted key and never makes
one. The names are product-neutral on purpose: an address is `<API>_ADDRESS` whether it is a URL,
a broker list or an SFTP host, because the binding's product is a setting.

The provider also registers a `names` model rule (`namesFindings`) that `meta verify` runs before
names are generated: when two sources (such as a role's own grant and a held token, or two held
tokens) would give one app the same variable name, it fails with `ERR_NAMES_CLASH`, naming the
app, both sources and the variable. Two things given one name during `namesContract(root)` are
also refused with `NamesError` (`ERR_NAMES_CLASH`), every clash listed: two variables of one app,
or two roles, databases, buckets, queues, topics or volumes, or two key-store keys (a secret
variable's `key`) held by different roles or for different outputs.

`addressesMarkdown(root, contract, settings?)` is the settings-facing part of the address list
(`addressList`, above — the adopted and borrowed entries; a resolved entry's address the platform
wires from the provider's own deployment, so no settings key supplies it) per environment, each
entry with the calling app, the variables it reads the address and the credential under, the key,
and the settings key that supplies the address
(`environments.<environment>.addresses.<api>`, an address or `{ "borrow": "<environment>" }`);
with settings, what that file gives each one.

## Volumes

`grant.volume` on the role an app runs as gives every app of that role the volume: `access: read`
or `readWrite`. An app that holds both, through its role and a group, writes. An app reads where the
files are from `<VOLUME>_PATH`, never a fixed path: the model does not hold the path, because each
target decides it.

`volumeMounts({ app, environment, target, provisions? }, settings)` says what an app has mounted, in
order of name: the resource, whether it is read-only, and `containerPath`. That is
`/mnt/<volume in kebab case>`, or the volume's `mountPath` setting for an image that insists on a
path of its own:

```json
{ "resources": { "acme::shop::Shop.uploads": { "mountPath": "/var/lib/shop/uploads" } } }
```

Every deploy pack that mounts a volume in a container reads this function. A pack never works out
the default path itself.

## Provisioning SQL

`provisioningSql(root)` writes one PostgreSQL script per `resource.rdb` of
every system the estate deploys (round 2 design slice 6, part 1): the roles that hold a
`grant.rdb` on it, and the roles that are members (`@memberOf`) of a group that does, at any
depth; their memberships; the database; its schemas and their owners; and each grant's
privileges. Every name is the names contract's (above): the role `<system>_<role>`, the database,
and the schemas the contract lists, or `public` when it lists none. Nothing here reads a
setting, a platform or a product.

The provisioning step runs each script with psql, as the administrator, before migrations:
`psql -v ON_ERROR_STOP=1 -f <file>`. It uses psql's `\gexec` (to create the database only when it
is missing) and `\connect`. Running it again changes nothing: a role is created only when
missing, and every `GRANT` and `ALTER ... OWNER` is a no-op when it already holds. It only
adds privileges to roles, and revokes only `PUBLIC`'s: a privilege the model no longer grants stays until it is removed by hand (comparing a
database with the model is `meta verify --db`'s). No password is written; the step sets each
login's password from the secret store. So it knows which, each script lists its `logins`: every
role it creates with `LOGIN`, and the key its password is kept under (`roleSecretKey(role,
resource, "password")`), the key `names.json` gives an app running as that role.
Migrations then run as the role that owns the database: `meta migrate` derives the same login and
reads the same key from the environment (core's `roleLoginName` and `roleSecretKey`, which this
pack's names are; [migrations-and-drift.md](../../docs/features/migrations-and-drift.md#migrations-run-as-the-databases-owner)).

The administrator is a superuser, or a role with `CREATEROLE` and `CREATEDB` that is not one, as
the master user of managed PostgreSQL is (`rds_superuser`). From PostgreSQL 16 such a role holds
only `ADMIN` on the roles it creates, so the script grants it each owning role `WITH INHERIT
TRUE, SET TRUE`: it can then make that role the owner of the database and schemas, connect, and
grant on what the role owns. The scripts need PostgreSQL 16 or later, and 17 or later when a
grant has `maintain: true`.

| `grant.rdb` | Becomes, on the schemas it covers (`@schema`, or every schema) |
|---|---|
| `access: owner` | Owns the schemas, and the database when it names no schema. Migrations run as this role, so it owns what they create |
| `access: readWrite` | `USAGE`; `SELECT, INSERT, UPDATE, DELETE` on tables; `USAGE, SELECT` on sequences |
| `access: read` | `USAGE`; `SELECT` on tables |
| `maintain: true` | `MAINTAIN` on tables, which refreshes a materialized view (PostgreSQL 17 and later) |

Table and sequence privileges are granted on what exists and, through `ALTER DEFAULT
PRIVILEGES` for each schema's owner, on what the owner creates later. Only the script's roles may
connect to the database (`PUBLIC` loses `CONNECT` and `TEMP`), and `PUBLIC` loses every privilege on
each schema it covers, `public` included. A service, user or token role logs
in; a group does not.

Refused with `ProvisioningError`, every case listed:

| Code | When |
|---|---|
| `ERR_PROVISION_OWNER_AMBIGUOUS` | Two roles own the whole database, or one schema |
| `ERR_PROVISION_NAME_TOO_LONG` | A role, database or schema name is longer than the 63 bytes PostgreSQL keeps, so two could be cut to one |

A script holding a `maintain` grant checks the server itself and, on a PostgreSQL older than 17,
stops with `ERR_PRODUCT_CANNOT` before it changes anything: there is no `MAINTAIN`, and only
ownership would let the role refresh. A database that no `grant.rdb` names is created with
nobody but the administrator able to connect.

## Cache grants

A `grant.keyValue` gives a role `read` or `readWrite` on the keys under a prefix. Nothing here writes a
script for it: each platform pack sets it up as far as its cache allows.

A cache grant limits reading and writing values, and only that. On Valkey, `SCAN`, `RANDOMKEY` and
`DBSIZE` still show a role the names and the number of keys outside its prefixes, because Valkey
cannot limit those commands by key pattern. Put no private data in a key's name, and where the names
themselves must stay private, use a separate `resource.keyValue`, which is a cache instance of its own.

On Railway the cache has one login for every app, so a grant's prefix and access are not enforced there at
all ([`packs/railway`](../railway/README.md#cache-grants-are-not-enforced-here)).

## The estate pattern

The app's repository declares its own deployments. A separate estate repository loads that model and
adds deployments the app never declared (a staging environment), using the loader's existing merge.
What differs between estates that deploy the same model (the host names, the Worker or service names,
the products, the stores) is in each estate's own `.metaobjects/settings.json`, so an estate overrides
nothing in the model to change it.

## Readers

`readBuild(app)` and `readProcesses(app)` return an app's build and processes as plain records
(resolving accessors, so an inherited build counts). A platform pack's generator reads through
them.

`estateTargets(root, settings)` is what runs on each target under the settings' placement, from
the same placement the settings rules check: each app with its environment, target, deployment and
the locations placed there, and each resource kept on a target (each provision's copies, and each
resource an app uses where it runs) with its provision when one is written. A location the rules
cannot place places nothing. `envRef(environment)` is an environment as the settings resolvers
take it. `adminKey(resource)` names the key a resource's administrator password is kept under
(`<SYSTEM>_<RESOURCE>_ADMIN_PASSWORD`), for an emitter that starts the server; `names.json` does
not list it, since no app reads it. `keyVariable(key)` is the environment variable a key-store
key is read from: the key, with each character outside `[A-Za-z0-9_]` made `_`, in upper case, and
a `_` in front when it starts with a digit. The compose pack reads all of these.

## The record of what is deployed

Every deploy pack records what it deployed, when, and from which version, so that a running application
shows its own record. The record has two halves, kept apart:

- **What it is**: the system's full name, the app, the environment, the deployment. It is the same at every
  generation, so it is written into the generated files (`identityLabels`) and checked for drift like the rest.
- **Which release it is**: the repository, commit, version, the commit's time and the hash of the model. It is
  read from git when something is built or deployed, and is never in a committed file.

Each pack writes the same two files, whatever its platform:

| File | Holds |
|---|---|
| `deploy/stamp.sh` | the one script that says which release a checkout is. POSIX shell; it needs git, and docker for the two verbs about containers |
| `deploy/stamp.model` | the hash of the model the deploy files were generated from (the generator fingerprint's, `modelHashTree`) and the metamodel's version |

```
sh deploy/stamp.sh                            the release, as shell assignments
sh deploy/stamp.sh build-info --system S      build-info.json, for the artifact being built
sh deploy/stamp.sh pin IMAGE                  the exact image a tag names now, by its digest
sh deploy/stamp.sh show compose PROJECT       the record of each container of a Compose project
sh deploy/stamp.sh show file PATH             the build-info.json in an artifact
```

| Release value | From |
|---|---|
| `RELEASE_COMMIT` | the checkout's commit |
| `RELEASE_VERSION` | `git describe --tags`, without the `v` a release tag starts with: `1.4.0` on the tag, `1.4.0-14-g2414721` past it, the commit when there is no tag; `-dirty` at the end when there are uncommitted changes, untracked files included |
| `RELEASE_CREATED` | the commit's time, not the clock's, so building a commit twice gives one value |
| `RELEASE_REPOSITORY` | the `origin` remote, any user name, password or token dropped |
| `RELEASE_MODEL` | `deploy/stamp.model` |

Where there is no git checkout (an image build in another system), the same names are read from the
environment. When commit, version or commit time is missing the script stops: it never writes `unknown`.

`build-info.json` goes into the built artifact: `system`, `app`, `owner`, `source`, `revision`, `version`,
`created` (the commit's time), `model`, `metamodelVersion` and `managedBy`, and under systemd `deployment`. It
names no environment, since one artifact may be deployed to several.

### What production refuses

"Production" is an `environment.stage` whose `@purpose` is `production`, whatever it is called.

| Rule | In production | Setting |
|---|---|---|
| A build or a deployment with uncommitted changes | refused | none: nothing allows it |
| A commit no tag names | allowed | `requireReleaseTag` refuses it, and an image `build.sh` did not build, whose tag is not known |
| An image named by a tag alone | `meta verify` advises (`WARN_IMAGE_NOT_PINNED`) | `requireImageDigest` makes it an error |

The settings are plain values of an app, for a purpose or for one environment, and so is `digest`, the exact
image of a `build.image`:

```json
"purposes": { "production": { "requireReleaseTag": true, "requireImageDigest": true } },
"environments": { "Production": { "apps": {
  "shop::Shop.api": { "digest": "sha256:<64 hexadecimal digits>" }
} } }
```

Any value but `false` switches a rule on, so a misspelt `true` does not switch it off. When one app of a
deploy script requires a release tag, the whole script does.

How each platform carries the record:
[Compose](../compose/README.md#which-release-is-running) in labels,
[systemd](../systemd/README.md#what-is-written) in a file of each release,
[Railway](../railway/README.md#which-release-is-running) in variables, and
[Cloudflare](../cloudflare/README.md#which-release-is-running) in variables and the version's own tag.
The record is not signed: it says what the build script was given, and whoever can push an image can label it
as they like.

## Sending the metadata snapshot

`snapshotStep(settings)` is the last step of a generated deploy script: the shell text that sends the
[metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
once the deployment has succeeded. It is undefined when the settings have no `snapshotServer`, and a
pack then writes nothing. A pack places `definition` before its own steps and `calls(...)` as the
script's last statements, and tells the call the project's directory (`projectDirFrom`), the nodes it
deployed, the environment, the commit and the version. Whatever goes wrong in the step is one warning.
An address, key or store the scripts cannot use throws `SnapshotServerError` at generation.

## Reading secrets

Every generated script reads a secret one way, from `secretPlace` and its shell text: the environment variable
of the key's name, or, where the store's settings say `"reader": "keys-axi"`, that tool. `"reader": "file"` on an
`env-file` store fills those variables from its private file first (`fileKeys`). No value is printed, put
on a command line or written to a file. One environment variable holds one value, so the scripts of one
environment cannot read the same key name from two stores, nor a name they use themselves; both are refused at
generation, or listed as a step by hand. [Generate a deployment](../../docs/features/deployments.md#secrets) shows
the use.

## Keys an app loads itself

`"loadKeys": true` on an app means the same on every platform, because every pack reads it here. `loadPlan` says which
keys the app loads when it starts, from which stores, and which login its host has to give; `heldKeys` lists the keys a platform that
holds them itself (Railway, Cloudflare) has to have. Every problem is reported at generation. The words for users
are in [Generate a deployment](../../docs/features/deployments.md#an-app-that-gets-its-own-keys).

## Ports

TypeScript only (ADR-0069's port rule: elsewhere a model that uses it fails by name). The settings rules need `@metaobjectsdev/sdk`, which reads the settings, as a peer.

## Checks

```
bun scripts/pack-vocabulary.ts delivery
bun scripts/pack-conformance.ts delivery
scripts/ci-local.sh --only packs
```

`typescript/test/snapshot-step.test.ts` runs the sending step's real text against a server on the
machine, a closed port, and stand-ins for `meta` and `keys-axi`. `typescript/test/secret-reader.test.ts` holds how a script reads a secret. `typescript/test/stamp.test.ts` runs
`stamp.sh` in real git repositories, with branches, tags and names that hold quotes and commands, and runs
ShellCheck on it. The script's source is `stamp/stamp.sh`; `bun run embed` copies it into the package. `test/sending.ts` holds the checks each
of the four packs runs on its own `deploy.sh`.
