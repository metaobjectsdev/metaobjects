# Changelog: delivery pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [Unreleased]

- **Fixed: a `resource.rdb` with `product: "sqlite"` drops server-only variables (`<RESOURCE>_HOST`, `<RESOURCE>_PORT`, `<RESOURCE>_USERNAME`, `<RESOURCE>_PASSWORD` and its generated password key)** in `appVariables`, `loadPlan`, `heldKeys`, and settings variable checks, keeping only `<RESOURCE>_NAME`. An app using a SQLite file no longer receives those four variables (which nothing read, because a SQLite file has no host, port, login, or password) and `loadKeys` no longer asks the secret store for a non-existent database password. `AppVariablesOptions` accepts an optional `target` so `resourceDefaults.<platform>.rdb.product` resolves alongside per-resource overrides; `names.json` stays model-only and unchanged.
- **Fixed: provisioning SQL connect-restriction comment names the database** (`-- Only the roles below may connect to <db>.` / `-- No grant.rdb names <db>: only the administrator may connect to <db>.`) so it is explicit that `REVOKE ALL ON DATABASE` applies only to that database.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

## [0.2.0]

- **The pack is `stable`** ([Stability labels](../../docs/features/stability-labels.md)). The words and the generated Compose and systemd output were proven on real applications.
- **New exports for a platform pack's `rollback.sh`**: `FILE_ROLLBACK`, `KEPT_RELEASES`, `ROLLBACK_NOTE`, `ROLLBACK_SECTION`,
  `ROLLBACK_SCHEMA` and `ROLLBACK_NEW_TABLES`, so every pack uses one file name and the same sentences. No vocabulary changes.
- **New setting: `"loadKeys": true` on an app.** The app gets its own keys when it starts, from Infisical or from a private file, in
  place of whoever deploys it. See [an app that gets its own keys](../../docs/features/deployments.md#an-app-that-gets-its-own-keys). New exports for a platform pack: `loadPlan`, `heldKeys`, `loadsKeys` and `loadScript`.
- **New: `"reader": "file"` on an `env-file` store.** The deploy scripts read their keys from that private file, and refuse it when others can read it.

## [0.1.0] (preview)

The first version on npm: `npm install --save-dev @metaobjectsdev/pack-delivery`. The entries below also say what changed since the
test builds (`0.1.0-rc.N`).

- **New: scripts read secrets from the environment.** A generated script reads each key from the environment variable of
  its name, so every key store works through its own command (`infisical run -- bash deploy.sh production`). `"reader": "keys-axi"` on an
  Infisical store keeps what the test builds did. A script needs no private tool. Refused: one key name in two stores
  of one environment, and a key named like a variable the scripts use.
  **Upgrading from a test build:** add `"reader": "keys-axi"` to the stores read with it, or run the scripts with the keys in their environment.

- **Requires core 1.4 (`>=1.4.0 <2.0.0`).** The range of the first test builds was `>=1.3.0 <2.0.0`.
  Upgrading: move every pack you use in the same change as core. `pack-config` `0.1.0-rc.1` does not load on core 1.4.

- **New: volumes reach the apps that use them.** An app whose role holds a `grant.volume` reads the volume's path
  from `<VOLUME>_PATH`. `volumeMounts` tells every deploy pack what to mount and where: `/mnt/<volume>`, or the new
  resource setting `mountPath`. A volume needs no `product`. New error `ERR_VOLUME_SPLIT`: apps that share a volume
  with no product are on two targets. Generated-output change: `names.json` gains the variable for each app that
  holds the grant.

- **New: `@healthCommand` on `runtime.process`, and cross-system `role.service @holds` wiring.** `@healthCommand`
  is a non-empty list of strings (`ERR_BAD_ATTR_VALUE`) mutually exclusive with `@healthPath`
  (`ERR_DELIVERY_HEALTH_CONFLICT`) for a process with no port. `namesContract` and `contractVariables` now emit
  adopted variables and secret keys (`keySource: "adopted"`) for every `role.token` a role `@holds`, and
  `settings` requires an adopted secret store when a held token carries secrets.

- **New: `@pausable` on `runtime.process`.** It marks a part, such as a worker or a nightly job, that can wait
  while the rest of the app runs. The deploy packs give their `control.sh` the words `pause` and `resume` for it. A
  host that cannot hold a pause says so and does not exit 0.

- **New: the record of what is deployed.** `stampFiles(modelHash)` returns `deploy/stamp.sh` and
  `deploy/stamp.model`, which the compose, systemd, railway and cloudflare packs write. The script reads the
  release (commit, version, commit time, repository, model hash) from git, writes `build-info.json`, finds the
  digest a tag names, and shows the record of what runs. For production it refuses uncommitted changes, with no
  setting to allow them, and with `requireReleaseTag` a commit no tag names. New app settings: `digest`,
  `requireReleaseTag`, `requireImageDigest`. See [the README](README.md#the-record-of-what-is-deployed).

- **New advice: `WARN_IMAGE_NOT_PINNED`.** An app in production that names its image by a `tag` and gives no
  `digest`; an error where `requireImageDigest` is set.

- **`@drainSeconds` is described as what it does.** It is how long a process is given to finish its work at every
  stop: by hand, at a restart and at a deployment. The text named only the replacement by a new deployment. Its
  type and its value do not change.
- **New: the words of `control.sh`.** The start, stop, restart, status and logs that the deploy packs write
  read their arguments and print their answers with one shared text, so they are the same on every host.

- **New: the step that sends the metadata snapshot.** `snapshotStep(settings)` returns the last step of a
  generated deploy script, or nothing when the settings have no `snapshotServer`; `projectDirFrom` says how
  a script reaches the project's directory. The compose, systemd, railway and cloudflare packs place it.

- **Provisioning revokes PUBLIC on every schema (plan row P2).** Each script adds `REVOKE ALL ON SCHEMA <schema> FROM PUBLIC`
  for every schema of the database, `public` included, whether a grant owns it or not, beside the `REVOKE ALL ON DATABASE`
  it already wrote. PostgreSQL gives `PUBLIC` `USAGE` on `public`, which `meta verify --db` reports as a privilege the model
  does not grant. A database provisioned before this keeps that privilege until the script runs again.

- **Role names come from core (plan row P1b).** `roleName` and the key a role's login password is kept
  under (`roleSecretKey(role, resource, PASSWORD_OUTPUT)`) are now `@metaobjectsdev/metadata`'s
  `roleLoginName` and `roleSecretKey`, because `meta migrate` connects as the role granted `owner` and
  must derive the same login and password variable the provisioning step uses. `keyVariable` is core's
  too. Every name and key is unchanged, and this pack's exports keep their signatures.
- **`WARN_ADOPTED_KEY_UNNAMED` (plan row H2, ADR-0070 Amendment 5).** The `residency` rule now advises
  when a deployed app calls an API whose provider the model deploys nowhere (an adopted key) and neither
  its `grant.api` nor its role names a `@credential`. The design listed it with the core rules as
  `ADV_ADOPTED_KEY_UNNAMED`; it reads deployments, which only this pack declares, so it moved here.
  The finding is reported at the role.
- **`readCron` moved to core.** The cron reader is `@metaobjectsdev/metadata`'s now, because the core
  rule `ERR_SCHEDULE_BREAKS_PROMISE` reads schedules with it. This pack re-exports it unchanged, so
  `import { readCron } from "@metaobjectsdev/pack-delivery"` still works.
- **A declared credential's key (ADR-0070 Amendment 3).** `@credential` on a role or a `grant.api` names a
  `credential.secret` node now, not a key. names.json holds that credential's derived key name,
  `<SYSTEM>_<CREDENTIAL>`, in the same shape as before; `appVariables` applies the settings'
  `credentials.<pkg::System.credential>` (`key`, and the variable's `credential` address, for the store)
  so every platform reads one answer. A role's `@credential` no longer prefixes its logins' password keys.
  The settings rules check a `credentials` key names a declared credential (`ERR_SETTING_NAMES_NOTHING`),
  and `ERR_SECRET_STORE_UNSET` counts only credentials whose settings name no store of their own. New
  exports: `credentialKey`, `credentialSetting`, `derivedCredentialKey`, `grantCredential`,
  `grantOwnCredential`, `roleCredential`, `variableCredential`.
- **An app's own variables and public hosts, read once (plan row W1).** `appVariables` adds the settings'
  `environments.<Env>.variables.<app>` to the names contract's variables, so the compose, systemd and
  Railway packs give an app the same names; one that already has a meaning is refused
  (`ERR_NAMES_CLASH`). `publicHosts` reads `environments.<Env>.hosts` for the jurisdictions an app runs in.
  `names.json` holds the model's variables alone and is unchanged.
- **One cron reader (plan row W1).** `readCron` reads a five-field `app.job @schedule`, or says why it has
  no one meaning; the systemd and Railway packs both use it. No generated file changes.
- `deployment.railway` is gone from the examples here: the Railway pack generates from
  `deployment.system` and `deployment.app`.

- **For platform emitters (the compose pack, plan row C1).** `estateTargets(root, settings)`
  returns what runs on each target under the settings' placement (apps and kept resources), read
  from the placement the settings rules already check, so an emitter places nothing itself.
  `envRef`, `adminKey(resource)`, `roleSecretKey(role, resource, output)`, `PASSWORD_OUTPUT` and
  `keyVariable(key)` (the environment variable a key is read from) are exported, and each
  provisioning script now lists its `logins` with the key each password is kept under. No
  generated file changes.

- **The nearest-copy rule (round 2 call 6) is adopted into the address list.** `addressList`
  now lists every API call an app makes in an environment, not only the ones that leave what the
  model deploys there: a call to an API the model deploys in the environment resolves, by the
  nearest-copy rule, to the copy it reaches — the copy in the same region, else the one in the
  same jurisdiction, else the only one; when several remain, each. Two corrections the trial
  recommended ship with it: an active-passive provider contributes one copy, its first location
  (the address follows the failover), and the rule covers operational APIs only (an event is
  consumed from the stream that carries it, not called at an address). The two calls the trial
  left with several — Parcels' US api calling Ledger, which runs activePassive in two EU regions
  — now decide. Exports the resolved entries' types (`AddressEntry` is a union of handed and
  resolved); `providerCopies` is gone, and with it the corpus's `expected/nearest-copy.json`:
  the result rides in `expected/verify.json`'s `addresses` (27 entries: 11 handed or borrowed,
  16 resolved). `addresses.md` keeps the settings-facing list, byte-identical.

- **Provisioning SQL (round 2 design slice 6, part 1).** `provisioningSql(root)`
  writes one PostgreSQL script per relational database the estate deploys, under the names
  contract's names: its roles (and the members of a group that holds a grant), memberships,
  database, schemas and owners, and each `grant.rdb`'s privileges on existing tables and, through
  default privileges, on tables created later; `maintain: true` becomes `MAINTAIN`. Run with psql
  as the administrator before migrations, a superuser or a `CREATEROLE`/`CREATEDB` role that is
  not one (managed PostgreSQL's master user), which the script grants each owning role with
  `INHERIT` and `SET`; a second run changes nothing. Refused, every case listed: two owners of a
  database or schema (`ERR_PROVISION_OWNER_AMBIGUOUS`) and a name longer than PostgreSQL keeps
  (`ERR_PROVISION_NAME_TOO_LONG`). A script with `maintain` refuses a server older than 17 itself
  (`ERR_PRODUCT_CANNOT`) before changing anything. The corpus gains
  `expected/provisioning/<database>.sql`, run twice on PostgreSQL 18 as each kind of administrator,
  with one allowed and one refused probe per role.

- **Names and addresses (round 2 design slice 7).** `deliveryNames(root, settings?)` writes
  `names.json`, the names contract: per deployed system, each role's name, each resource's
  database, bucket, queue, topics and consumer groups, and each app's variables, derived from its
  role's grants and the kind of each resource, with an address and a credential variable per API
  it calls; a secret variable carries its key-store name, generated or adopted, never a value.
  And `addresses.md`, the address list per environment with the variables and the settings key
  each entry needs, and, given settings, what they supply. Names come from the model alone:
  `names.json` is byte-identical under setups A, B and C. Two things given one name are refused
  (`ERR_NAMES_CLASH`). Exports `namesContract`, `addressesMarkdown`, `deliveryNames`,
  `roleName` and `NamesError`. The corpus gains `expected/names.json`, `expected/addresses.md`
  and `setups/{a,b,c}/addresses.md`; setups B and C leave seven addresses unset, as the design
  counts.

- **No longer requires the systems pack.** Systems, apps and resources are core vocabulary
  (ADR-0070), and the references the pack resolves in its own code (a platform deployment's
  `@app`, a value's `@producedBy`, and what the placement, residency and settings rules follow) go through
  the loader's own lookup, core's `lookupReference`, instead of the systems pack's hand-written
  resolver. The pack now exports the helpers the platform packs share (`refList`, `resolveIn`,
  `checkRefs`, `packTypeMaps`); `checkRefs` reports a name that two nodes of the wanted kinds
  share as ambiguous. Fixtures use `system.software` and core's `resource.rdb`.

- **Residency rules and the address list (ADR-0070, rules P7, P8 and P10), run by `meta
  verify`.** A second model rule, `residency`, runs after `placement`: confined data's copies,
  witness included, stay in one jurisdiction (`ERR_RESIDENCY_SPLIT`); a deployment bound to a
  confined provision runs inside its jurisdiction (`ERR_RESIDENCY_REACHED_FROM_OUTSIDE`); two
  jurisdictions share no country (`ERR_JURISDICTIONS_SHARE_COUNTRY`, round 3's ruling that keeps
  the meaning of jurisdiction containment free in 1.4.0). Three advisories, at `warn`:
  `WARN_ACTIVE_ACTIVE_SINGLE_WRITER` (an active-active app writes to a standby provision),
  `WARN_PROVISION_UNUSED` and `WARN_DEPLOYMENT_MODE_WITHOUT_REGIONS` (the design's
  `ERR_DEPLOYMENT_MODE_WITHOUT_REGIONS`, shipped as advice as the design advised; the design's
  `ADV_` prefix is `WARN_` under the rule hook). Exports `residencyFindings`, `residencyRule`,
  `addressList` (every API call that leaves what the model deploys in an environment, adopted
  or borrowed) and `providerCopies` (the nearest-copy rule of call 6, on trial). The corpus's
  `expected/verify.json` now holds both rules' findings (three advisories, no error), the 52
  derived provisions and the 11 addresses; `expected/nearest-copy.json` holds the trial;
  `cases.json` gains 9 cases, each naming the rules it pins.

- **Settings rules (ADR-0070, round-2 design section 4.3, round 3's faults 6 and 7), run by
  `meta verify`.** A third model rule, `settings`, after `residency`, reads the model and the project's
  `.metaobjects/settings.json`, which `meta verify` now hands every model rule as
  `context.settings`: a settings key that names nothing in the model
  (`ERR_SETTING_NAMES_NOTHING`, the guard call 5 depends on); a location with no target, or a zone
  its target lacks (`ERR_LOCATION_UNPLACED`); placement rules that tie on different targets
  (`ERR_PLACEMENT_AMBIGUOUS`); two regions on one target outside development and test (`ERR_REGIONS_SHARE_TARGET`); a target
  outside its location's jurisdiction, `any` allowed for development and test
  (`ERR_TARGET_OUTSIDE_JURISDICTION`); a kind of resource with no product
  (`ERR_PRODUCT_UNSET`); a product that cannot do what the provision asks, an unknown product
  refused (`ERR_PRODUCT_CANNOT`); a product that does not speak a pinned messaging protocol
  (`ERR_PRODUCT_PROTOCOL_MISMATCH`); a target or an adopted key with no secret store
  (`ERR_SECRET_STORE_UNSET`). Advisories `WARN_TARGET_NO_ZONES` and `WARN_PRODUCT_LIMITATION`.
  Exports `settingsRule`, `settingsFindings` and the `PRODUCTS` capability table. New peer
  dependency `@metaobjectsdev/sdk`. New corpus `fixtures/quillhaven/setups/`: the design's three
  settings files, `expected.json` (setup B's one zone advisory) and `cases.json` (20 cases;
  `rates-db` made `multiWriter` and `strong` refuses in all three setups, and passes in A and B
  with `aurora-dsql` chosen for that resource). The address rule (`ERR_ADDRESS_UNSET`) is not in it.

- **Placement rules (ADR-0070, rules P1 to P6, P9 and P11), run by `meta verify`.** The
  provider registers one model rule, `placement`, on the rule hook: a deployment over more than
  one region states `@mode` (`ERR_DEPLOYMENT_MODE_UNDECLARED`); one app runs at most once per
  region per environment, a `deployment.app` replacing its system's deployment for that app in
  the regions they share (`ERR_DEPLOYMENT_OVERLAP`); a provision over more than one region states
  `@replication`, and a resource used from more than one region has one
  (`ERR_REPLICATION_UNDECLARED`); `multiWriter` states `@consistency`
  (`ERR_CONSISTENCY_UNDECLARED`); a deployment binds to at most one provision of each resource
  it uses (`ERR_PROVISION_AMBIGUOUS`); a `deployment.app` does not make a job `activeActive`
  (`ERR_JOB_ACTIVE_ACTIVE`); `multiWriter` with `strong` has three separate sites
  (`ERR_STRONG_QUORUM`), counted from the copies, a witness adding one site only when it is
  separate (this corrects the round-3 design's counting, which counted a region witness as
  every zone of its region). New attribute `provision.resource @witness` (a region or zone that
  votes), with `ERR_WITNESS_WITHOUT_STRONG` and `ERR_WITNESS_NOT_SEPARATE`. Exports
  `placementFindings`, `derivedProvisions` (the provisions nobody wrote, rule P3), `placementRule`
  and `nodeAddress`. New corpus `fixtures/quillhaven/`: the design's four estate files over the
  shared Quillhaven systems corpus, `expected/verify.json` (no finding, 52 derived provisions)
  and `cases.json` (18 cases).

- **The estate vocabulary (ADR-0070, calls 3 to 6): where systems and apps run.**
  `location.jurisdiction` (`@countries`, ISO 3166-1 alpha-2, required) holds `location.region`,
  which holds `location.zone`; jurisdictions do not nest, so a region belongs to exactly one.
  `environment.stage` is the one kind of environment, with `@owner` (an organization, required),
  `@purpose` (`production`, `staging`, `test` or `development`, required) and `@lifespan`
  (`standing`, the default, or `ephemeral`). `deployment.system` (`@system`) and
  `deployment.app` (`@app`) place a system or one app in an environment at `@locations`
  (regions or zones, required) with an optional `@mode` (`activeActive`, `activePassive`).
  `provision.resource` (`@resource`, `@environment`, `@locations`) says how a resource's copies
  in more than one region relate: `@replication` (`none`, `standby`, `multiWriter`) and
  `@consistency` (`strong`, `eventual`). None of `@mode`, `@replication` or `@consistency`
  defaults. Every reference is declared with the reference facet, so the loader resolves it and
  raises `ERR_DELIVERY_UNRESOLVED_REF`; a misspelt country is `ERR_BAD_ATTR_VALUE`. Fixtures
  `delivery-estate-quillhaven` (a cut of the Quillhaven estate: two jurisdictions, four
  environments, system, app and provision nodes) and five error cases. The placement and
  residency rules over these words are `meta verify` rules, described in the entries above.

  Retired: `environment.standing`, `.ephemeral` and `.local` (an environment is
  `environment.stage`; "local" is where an environment is placed, which is a setting), and
  `deployment.base`'s `@app`, `@domains`, `@replicas`, `@region`, `@branch`, `@secrets` and its
  `value.*` children. `deployment.base` keeps only `@environment`. A platform, product, size,
  count, host name or identifier is a setting keyed by the node's name, not an attribute. The
  `railway` and `cloudflare` packs declare those attributes and `value.*` children on their own
  `deployment.<platform>` subtypes until they move onto `deployment.system` and
  `deployment.app`. The `DEPLOYMENT_ATTR_DOMAINS`, `_REPLICAS`, `_REGION`, `_BRANCH` and
  `_SECRETS` and `ENVIRONMENT_SUBTYPE_STANDING`, `_EPHEMERAL` and `_LOCAL` exports are gone.

  How the pack's other kinds stand under ADR-0070's test: `build.dockerfile`, `.command` and
  `.static` stay here, extending core's `build.base`; `runtime.process` stays, since how a
  process starts and is checked is the same in every environment and names no platform;
  `value.literal` and `value.ref` stay only as children of the platform deployments, and go
  with them: on the new deployments a value that differs per environment is a setting and an
  address is derived.

- **`build.base` is core's from metamodel 1.4.** Core registers `build.base` and `build.image`
  and lets an app hold one build (ADR-0070), so this pack's `build.dockerfile`, `.command` and
  `.static` extend core's base and the pack requires metamodel 1.4. Each still declares
  `@watchInclude` and `@watchExclude`, and an app still has at most one build of any kind: core's
  loader now enforces that bound (`ERR_TOO_MANY_OCCURRENCES`, counting a build the app inherits
  through `extends`), so the pack no longer checks it itself. `readBuild` also reads
  `build.image @repository`.

- **First version.** `environment.standing`, `.ephemeral`, `.local`; `build.dockerfile`,
  `.command`, `.static` (at most one per app); `runtime.process`; the abstract `deployment.base`
  a platform pack specialises; `value.literal` and `value.ref`. A deployment's `@app` and
  `@environment` and a `value.ref`'s `@producedBy` are resolved at load (`ERR_DELIVERY_UNRESOLVED_REF`);
  `@secrets` and `@setting` are names only. A deployment holds one value per `@setting`
  (`ERR_DELIVERY_DUPLICATE_SETTING`) and a model one deployment per (`@app`, `@environment`)
  (`ERR_DELIVERY_DUPLICATE_DEPLOYMENT`). TypeScript port.
- An abstract deployment (`"abstract": true`) is a template for the deployments that extend it:
  the one-deployment-per-(`@app`, `@environment`) check skips it, so a base that names an
  environment no longer collides with its own child.
- `@watchInclude` on every `build.*`, beside `@watchExclude`: the paths whose change starts a
  build, for an app that lives in one directory of a monorepo.
- `@path` on `value.ref`: a path appended to a URL output (`/api`), for a setting that addresses
  one context of another app.
- `readBuild(app)` and `readProcesses(app)`: an app's build and processes as plain records, for a
  platform pack's generator to read instead of decoding the attributes itself.
- `ERR_DELIVERY_UNSUPPORTED_OUTPUT`: a `value.ref` that asks for an output its producer does not
  have fails the load: `@path` on an output that is not a URL, an app asked for its `url`, `user`
  or `password`, or for its `port` or `privateUrl` when no process declares a `@port`.
