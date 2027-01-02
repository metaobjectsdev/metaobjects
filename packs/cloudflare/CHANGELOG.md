# Changelog: cloudflare pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [Unreleased]

- **Fixed: a `resource.rdb` with `product: "sqlite"` drops `<RESOURCE>_HOST`, `<RESOURCE>_PORT`, `<RESOURCE>_USERNAME`, and `<RESOURCE>_PASSWORD`** (passing the target to `appVariables` so platform defaults resolve too), keeping only `<RESOURCE>_NAME`. An app using a SQLite file loses those four variables (which nothing read) and is no longer asked for a database password key.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

## [0.2.0]

- **The pack is `stable`** ([Stability labels](../../docs/features/stability-labels.md)). Apps of a downstream consumer run on it.
- **New: `rollback.sh`.** `bash rollback.sh <environment> [<version, commit or id> | --list]` deploys an older Worker version or Pages
  production deployment again and asks its domains. You name it: Cloudflare does not say which release was healthy, so with no
  name the script lists the releases it could be and exits 2. It has not been tried on Cloudflare itself.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- The README's settings example is accepted: `compatibilityFlags` is a comma-separated string, not a list.
- **Requires `pack-delivery` 0.2** (`>=0.2.0 <0.3.0`) and `pack-config` 0.2. Upgrade the packs you use together.
- **New: `deploy.sh` can check the keys first.** Set `"loadKeys": true` on the app: when a key it needs is not among its secrets on
  Cloudflare, `deploy.sh` names it and deploys nothing. See [an app that gets its own keys](../../docs/features/deployments.md#an-app-that-gets-its-own-keys).
  A project that does not set it gets the same files as before.
- **New: the scripts can read keys from a private file**, with `"reader": "file"` on an `env-file` store.
- **Fixed: `sync-secrets.sh <environment> --dry-run` says what the real run does.** It now reads the private file as the real run does, and says which keys
  would be copied, which optional ones are not set and skipped, and at which missing one the run would stop. Before, it said of a key that was not set that it would be copied.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

## [0.1.0] (preview)

The first version on npm: `npm install --save-dev @metaobjectsdev/pack-cloudflare`. The entries below also say what changed since the
test builds (`0.1.0-rc.N`).

- **The scripts read secrets from the environment.** `deploy.sh`, `sync-secrets.sh`, `doctor.sh` and the others read each key from the
  environment variable of its name, and no longer need the `keys-axi` tool. `"reader": "keys-axi"` on an Infisical store
  keeps the scripts of the test builds. See [secrets](../../docs/features/deployments.md#secrets).
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **Requires core 1.4 (`>=1.4.0 <2.0.0`).** The range of the first test builds was `>=1.3.0 <2.0.0`.
  Upgrading: move every pack you use in the same change as core. `pack-config` `0.1.0-rc.1` does not load on core 1.4.

- **Refused: `app.job @timeZone` other than `UTC` (`ERR_CLOUDFLARE_SCHEDULE`).** Cloudflare Cron Triggers run in UTC only.

- **An app that is granted a volume is refused (`ERR_CLOUDFLARE_VOLUME`).** Cloudflare has no disk that lasts. Keep
  the files in a `resource.objectStore` (R2), or place the app on another target.

- **Breaking: queue consumers now require `app.job @onMessages` (`ERR_CLOUDFLARE_TRIGGER`).** The pack no
  longer guesses `queues.consumers` from `grant.queue @access: consume`: an `app.job` with a consume grant
  and no `@onMessages`, or a non-job app (such as `app.service`) whose role consumes a queue, is refused with
  an error naming the app, the queue and how to declare it. `@onFiles`, `@onEvents` and
  `runtime.process @healthCommand` are listed in `unexpressed.md`.
  Upgrading: add `onMessages: [<queue>]` on any `app.job` that relied on `grant.queue consume`, or move a
  consuming `app.service` to an `app.job` with `onMessages: [<queue>]` on the same Worker.

- **New: `control.sh pause` and `resume`.** They hold and free the delivery of a queue that only `@pausable`
  parts read. A marked part that Cloudflare cannot hold, such as a Cron Trigger, is named, and `pause` does not
  exit 0. Tested with a stand-in `wrangler`; Cloudflare itself was not contacted.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **A Worker is told its whole release.** `deploy.sh` also passes the commit time and the model hash, and gives
  the version as the deployment's `--tag`, which the Worker reads from its new `CF_VERSION_METADATA` binding. For
  production it refuses a checkout with uncommitted changes, and with `requireReleaseTag` a commit no tag names, so it
  now needs a git checkout or the `RELEASE_*` variables. `RELEASE_VERSION` no longer starts with a tag's `v`. Tested
  as text and with a stand-in `wrangler`; Cloudflare itself was not contacted.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **New: `control.sh`.** `status` and `logs --follow` for a Worker or a Pages project, through `wrangler`.
  `start`, `stop` and `restart` say that Cloudflare does this itself and exit 2. It follows Cloudflare's
  documentation and has not been tried there.

- **`deploy.sh` can send the metadata snapshot.** When the settings have a `snapshotServer`, the last step
  sends the [metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
  to it once the deployment has succeeded. Whatever goes wrong there is a warning, and the script still
  succeeds. Without the setting no file changes.

- **Access applications and Pages custom domains are listed with their manual steps (plan row CF2).**
  `unexpressed.md` now names a Cloudflare Access application for each host of an `app.service` that is
  not `@public`, with the roles holding a `grant.api` on an API it provides as the ones the policy
  lets in, and Access for its workers.dev name when `workersDev` is true. A Pages project's custom
  domain gets the dashboard step and the CNAME to `<project>.pages.dev` for a zone elsewhere; a host on
  a preview branch gets a CNAME to the branch's alias, since a project's custom domain serves only
  its production branch. Nothing new is read: `@public`, `@provides`, `grant.api`, `hosts` and
  `workersDev` already existed. A Worker that handles inbound email is not covered yet: it needs
  vocabulary on the app. New golden estate `gatehouse`.
- **Breaking: Cloudflare is generated from the one deploy model (plan row CF).** `cloudflareFiles()`
  reads `deployment.system` and `deployment.app`, the settings' placement on a target whose platform has
  `"emitter": "wrangler"`, the names contract, the grants and the settings' secret stores, as the
  railway, compose and systemd packs do. The pack registers no vocabulary and requires the delivery and
  config packs only. Retired, each refused at load with an error that names its replacement and points
  here: `deployment.worker`, `deployment.pages`, `cloudflare.d1`, `.kv`, `.r2`, `.queue` and
  `.ratelimit`; the systems pack's `resource.database`, `.bucket` and `.keyvalue`, `@engine` and
  `@managedBy` on a resource and `@needs` on an app (the systems pack is removed; `@settings` on an
  app is now a typed link to `object.settings` registered by the config pack, with per-environment
  values in `environments.<Env>.settings`); and
  the config pack's `vault.infisical` and `scope.env`, which only this pack read.

  Also removed: the six single-file generators (`wranglerConfigFile()`, `cloudflareRunnerScript()`,
  `cloudflareDeployScript()`, `cloudflareSyncSecretsScript()`, `cloudflareDoctorScript()`,
  `cloudflareUnexpressedFile()`) and the options `app`, `topLevel` and `paths`.
  `cloudflareFiles({ dir?, target? })` writes the whole tree, one directory per Worker or Pages project
  under `deploy/<platform>/`, and a deploy skill for each.
- **Bindings come from grants.** A Worker binds each resource its role is granted that the settings keep
  in `cloudflare-d1`, `cloudflare-kv`, `cloudflare-r2` or `cloudflare-queues`, named by the names
  contract; a `publish` grant on a queue is a producer and `consume` a consumer. A resource on another
  product is not bound, and its address variables are listed for a hand step.
- **A job runs in its service's Worker.** An `app.job` given the same `name` as a service's Worker is that
  Worker's Cron Trigger. A weekday is written by name (`MON`), since Cloudflare's cron counts 1 as
  Sunday.
- **Each Worker says which release it is**, in the `RELEASE_` variables the systemd and railway packs
  write: the project, app and environment in `vars`, and the version, commit, repository and deploying
  commit from `deploy.sh` (`wrangler deploy --var`). A Pages build is given all seven.
- **Rate limiters are a hand edit.** A rate limiting binding's limit and period are design facts the
  model has no word for yet, and settings are not their home: add the `ratelimits` entry to the Worker's
  `wrangler.jsonc` by hand, which `meta gen` keeps. So is any key `@extra` held.

- **Requires the systems pack directly, and metamodel 1.4.** The delivery pack no longer pulls it
  in. The Cloudflare emitter still reads what is left of it (`resource.database`, `.cache`, `.bucket`,
  `.keyvalue`, `@engine`, `@version`, `@managedBy`, `@needs`, `@settings`) until plan row
  CF moves it onto core's kinds, grants and settings. Fixtures use core's
  `system.software`; `@calls` and the outside systems it named are gone (`grant.api` replaces
  them). References resolve through the loader's lookup (the delivery pack's `resolveIn`).

- `deployment.worker` and `deployment.pages` declare `@app`, `@domains`, `@replicas`, `@region`, `@branch`, `@secrets` and
  their `value.*` children themselves: the delivery pack's `deployment.base` now holds only
  `@environment`, which the loader resolves through the reference facet. Environments are the
  delivery pack's `environment.stage` (`@owner`, `@purpose`, `@lifespan`); the fixtures and
  tests declare an `organization.company` to own them. No generated file changes.
- **First version.** `deployment.worker` (a Worker, with or without static assets) and
  `deployment.pages` (a Pages site) on the delivery pack's `deployment.base`, held to its
  references, and the Worker's bindings `cloudflare.d1`, `.kv`, `.r2`, `.queue` and
  `.ratelimit`. An abstract deployment holds what every environment shares; each environment's
  deployment `extends` it and holds only its differences.
- **Generators**: `wrangler.jsonc` (the top-level environment plus one complete `env` block per
  other environment, each fact commented with the model node it comes from, valid against
  Wrangler 4.168.0's schema), `deploy/cloudflare/wrangler.sh` (wrangler as the deployment's
  narrow API token from the vault, the global-key variables unset, a pinned wrangler),
  `deploy.sh`, `sync-secrets.sh` (vault to Cloudflare through `keys-axi`, `wrangler secret put`
  from stdin), `doctor.sh` and `unexpressed.md`.
- Fixtures `cloudflare-worker-environments`, `cloudflare-worker-cron-ratelimits`,
  `cloudflare-pages-site` and `cloudflare-pages-secrets` with golden output, five load-error
  fixtures, a coverage test that holds the output to every fact of the hand-written configurations
  the fixtures are modelled on, and tests that run the generated scripts against stubbed
  `keys-axi` and `npx`. TypeScript port.

### Moving off `deployment.worker`, `deployment.pages` and `cloudflare.*`

These steps keep the running Workers, Pages projects, databases and secrets. Do one system at a time,
a staging environment first. Nothing changes on Cloudflare before step 10.

1. **Write down what Cloudflare has.** For each environment, keep each Worker's and Pages project's
   name, the binding names in the old `wrangler.jsonc`, every key under `@extra`, every rate limiter,
   and the secret **names** on each Worker (`wrangler secret list --name <worker>`) and Pages project
   (`wrangler pages secret list --project-name <project> --env production|preview`), which print no
   value.
2. **Say what runs where.** Replace every `deployment.worker` and `deployment.pages` with one
   `deployment.system` per system and environment (`@environment`), and a `deployment.app` only for an
   app that differs. An abstract deployment shared by the environments goes: what they share is in the
   model once. Add to `.metaobjects/settings.json` a target on a platform whose emitter is `wrangler`,
   and place the system on it (`placement`).
3. **Move each attribute to the settings.** `<Env>` is the environment, `<app>` the app's address
   (`pkg::System.app`):

   | Was | Now |
   |---|---|
   | `@environment` | `@environment` of the `deployment.system` |
   | `@app` | nothing: the system's apps run where it is placed |
   | `@script` (Worker), `@project` (Pages) | `environments.<Env>.apps.<app>.name` |
   | `@main`, `@compatibilityDate`, `@compatibilityFlags`, `@workersDev`, `@assetsBinding`, `@notFound` | the same names in `environments.<Env>.apps.<app>` |
   | `@workerFirst`, `@workerFirstPaths` | `workerFirst` in the same place: `true`, or the patterns separated by spaces |
   | `@branch` | `branch` in the same place |
   | the choice of `deployment.worker` or `.pages` | `product`: `workers` or `pages` in the same place. Absent, an `app.client` with no process is Pages |
   | `@jobs` | give each `app.job` the Worker's `name`: it becomes that Worker's Cron Trigger |
   | `@domains` | `environments.<Env>.hosts.<app>` (one name; a second is a hand edit, step 7) |
   | `@region`, `@replicas` | nothing: Cloudflare runs one copy everywhere |
   | `@tokenVault`, `@tokenSecret` | `tokenStore`, `token` on the target, and `accountId` there too |
   | `@secrets` (a `vault.infisical` with its `scope.env`) | `secrets.stores`, chosen by `secrets.adopted` or `environments.<Env>.secrets.adopted`; a scope's `@project` and `@env` are the store's `project` and `env` |
   | `value.literal` | `environments.<Env>.variables.<app>.<NAME>` |
   | a secret setting | `environments.<Env>.variables.<app>.<NAME>`: `{ "key": "<its name in the store>" }` |
   | `value.ref` to another app | a `grant.api` on the app's role: it gives `<API>_ADDRESS` |
   | `@extra` | a hand edit to the new `wrangler.jsonc` (step 7) |

4. **Move the resources and the bindings.** `resource.database` is core's `resource.rdb`,
   `resource.bucket` is `resource.objectStore`, `resource.keyvalue` is `resource.keyValue`. `@needs`
   becomes a role (`@runsAs`) with a grant on each resource (`readWrite`, `publish`, `consume`, …);
   `@engine` / `@managedBy` go, and `@settings` is now a checked link to `object.settings` in the
   config pack with per-environment values in `environments.<Env>.settings`. Each binding becomes
   the product and the provision's settings:

   | Was | `resourceDefaults.cloudflare.<kind>` | `environments.<Env>.provisions.<provision>` |
   |---|---|---|
   | `cloudflare.d1` (`@databaseName`, `@databaseId`, `@migrationsDir`) | `rdb`: `"product": "cloudflare-d1"` | `databaseName`, `databaseId`, `migrationsDir` |
   | `cloudflare.kv` (`@namespaceId`) | `keyValue`: `"product": "cloudflare-kv"` | `namespaceId` |
   | `cloudflare.r2` (`@bucketName`) | `objectStore`: `"product": "cloudflare-r2"` | `bucket` |
   | `cloudflare.queue` (`@queue`) | `queue`: `"product": "cloudflare-queues"` | `queue` |
   | `cloudflare.ratelimit` | nothing: a hand edit (step 7) | |

   A key that every environment shares can sit in `resourceDefaults` instead.
5. **Keep the names.** Set `name` for every Worker and Pages project not called `<system>-<app>`
   (production) or `<system>-<app>-<environment>`: a different name is a new, empty Worker or project. A
   binding is now named by the names contract, the resource's name in upper snake case: name the
   resource so that it matches the old binding (`rateLimit` is `RATE_LIMIT`), or change the code that
   reads `env.<BINDING>`.
6. **Name every variable.** Compare step 1's names with the new `vars` and `secrets.required`. One left
   over is a name the names contract changed, which the code has to read, or one of the app's own, which
   goes under `variables`. Never put a secret's value in the settings file.
7. **Generate, and carry the hand edits.** Run `meta gen`. Add each rate limiter, `@extra` key and second
   domain from step 1 to each environment's block of `deploy/<platform>/<system>-<app>/wrangler.jsonc`
   (an env block inherits no binding); `meta gen` keeps them from now on. Run `meta gen` again: the file
   must not change. Read `deploy/<platform>/unexpressed.md`: each line is a step or a limit.
8. **Remove the old files.** The old `wrangler.jsonc`, `deploy/cloudflare/wrangler.sh`, `deploy.sh`,
   `sync-secrets.sh`, `doctor.sh` and `unexpressed.md`. Point anything that ran `wrangler` against the
   old file at the new directory.
9. **Check.** `bash deploy/<platform>/<system>-<app>/doctor.sh <environment>` names each key missing from
   its store and each secret missing on Cloudflare, and runs `wrangler deploy --dry-run`.
10. **Deploy one environment, a staging one first**, with an app version that reads the new names:
    `bash deploy.sh <environment>`. It syncs the secrets, builds and deploys.

**Not carried over.** A rate limiter in the model, and `@extra`: both are hand edits in
`wrangler.jsonc` until the model has words for them (held for the owner). A second custom domain per
environment. A Pages project's custom domains and git connection, which were never written either: they
are listed in `unexpressed.md`.
