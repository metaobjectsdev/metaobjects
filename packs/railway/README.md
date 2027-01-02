# railway pack

Railway as a deployment platform. For every target whose platform's `emitter` setting is
`railway-ts`, the pack writes Railway's Infrastructure as Code file for the target's project, the
scripts that deploy it, and the list of what that file cannot hold. It reads the same model and
settings as the [`compose`](../compose/README.md) and [`systemd`](../systemd/README.md) packs, and
registers no vocabulary of its own. Preview, TypeScript only
([ADR-0069](../../spec/decisions/ADR-0069-independent-packs.md)).

**Install.** `npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/pack-config @metaobjectsdev/pack-delivery @metaobjectsdev/pack-railway`. Generating needs
Node.js, whatever language your app is written in; what it writes does not. Start with
[Generate a deployment](../../docs/features/deployments.md), a complete example.

The generator writes files and stops: MetaObjects never talks to Railway or to a key store. The
scripts do, with the `railway` CLI, when someone runs them. Make the project first with
`railway init --name <project>` before the first deploy. They read each secret from the environment variable
of its name, so any key store works through its own command
([secrets](../../docs/features/deployments.md#secrets)). `"reader": "keys-axi"` on an Infisical store makes them
fetch each key with that tool instead, and `"reader": "file"` on an `env-file` store makes them read a private file on your machine.
A changed key reaches the app with the next deployment. `restart` keeps the old value.

**Coming from `deployment.railway`?** The steps are in [CHANGELOG.md](CHANGELOG.md#moving-off-deploymentrailway).

```ts
import { defineConfig } from "@metaobjectsdev/cli";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { provider as railwayProvider, railwayFiles } from "@metaobjectsdev/pack-railway";

export default defineConfig({
  providers: [deliveryProvider, railwayProvider],
  targets: { root: { outDir: "." } },
  generators: [railwayFiles({ target: "root" })],
});
```

```jsonc
// .metaobjects/settings.json
{
  "targets": {
    "shop-eu": { "platform": "railway", "project": "shop", "region": "europe-west4-drams3a", "country": "NL" }
  },
  "placement": [{ "target": "shop-eu" }],
  "platforms": { "railway": { "emitter": "railway-ts" } },
  "resourceDefaults": { "railway": { "rdb": { "product": "railway-postgres" },
                                      "keyValue": { "product": "railway-redis" } } },
  "environments": { "Production": {
    "apps": { "acme::Shop.api": { "githubRepo": "acme/shop", "branch": "main", "replicas": 2 } },
    "hosts": { "acme::Shop.api": "api.shop.example" },
    "variables": { "acme::Shop.api": { "LOG_LEVEL": "info", "MAIL_KEY": { "key": "SHOP_MAIL_KEY" } } }
  } },
  "secrets": {
    "stores": { "vault": { "product": "infisical", "project": "shop", "env": "prod" } },
    "generated": { "railway": "vault" },
    "adopted": "vault"
  }
}
```

Give the files a target whose `outDir` is the repository root: `deploy/` and `.claude/skills/` belong
there. `railwayFiles({ dir })` puts the tree in a subdirectory.

## Settings

| Setting | Means |
|---|---|
| target `project` | The Railway project's name. Required |
| target `region` | Where its services and databases run. Absent: Railway's default |
| target `partial` | The name the file manages its services under (Railway's [named partial](https://docs.railway.com/infrastructure-as-code)). Absent: the project's name. Two targets of one project give one name. An apply deletes what that partial declared before and no longer does, so keep the name (or move ownership with `railway config partials transfer`; see [adopting a project](#adopting-a-project-that-already-uses-railwayts)) |
| app `service` | The Railway service's name. Absent: `<system>-<app>`. Also under `resources.<resource>`, for a database |
| resource `name`, `provision` | Physical database/bucket/queue/volume name in this environment (`name`), and `"create"` (default) or `"existing"` (`provision`). An existing resource is omitted from `.railway/railway.ts` and `provision.sh` (not created, backed up or removed) while its apps' variables and resolved physical name are still wired |
| resource `backupSchedule`, `backupDays` | Shared backup settings; Railway's IaC file has no place for them, so they are noted in `unexpressed.md` |
| volume `mountPath` | Where the app sees the volume. Absent: `/mnt/<volume>`, in kebab case |
| volume `sizeMB` | The volume's size in megabytes. Absent: Railway's default for your plan. Railway treats a smaller size than before as destructive |
| app `consumerGroup` | Overrides the derived `<system>.<app>` consumer group name |
| app `githubRepo`, `branch`, `checkSuites` | The GitHub repository (`owner/name`) Railway builds the app from, the branch whose pushes deploy it, and whether a deploy waits for GitHub's check suites |
| app `source` | How Railway gets the app's code: `repo` (from `githubRepo`, built on a push) or `upload` (sent by `deploy.sh` with [`railway up`](https://docs.railway.com/cli/up) at every run). Absent: `repo` when `githubRepo` is set. An image is its own source, and an upload names no repository |
| app `tag`, `digest` | The tag of a `build.image`, or its exact digest (`sha256:…`), which wins |
| app `requireReleaseTag`, `requireImageDigest` | Stricter rules for production: [what production refuses](../delivery/README.md#what-production-refuses) |
| app `replicas` | How many copies run. 1 unless set |
| app `loadKeys` | `true`: the app's start command first checks that every key it needs is set on Railway, and stops with the name of one that is not. No key store is asked: `sync-secrets.sh` puts the keys there, and says which optional ones it left out. The app needs a `runtime.process` with a `@command`, and its image a shell. [How it works](../../docs/features/deployments.md#an-app-that-gets-its-own-keys) |

The rest is the shared settings format ([docs/features/settings.md](../../docs/features/settings.md)):
`apps` gives cross-environment app settings, `environments.<Env>.resources` gives per-environment
resource settings, `hosts` gives the public names, `paths` lists route paths (noted in `unexpressed.md`),
`variables` an app's own variables, `addresses` the APIs outside the model, `resourceDefaults` the
products, `secrets` the stores. `railwayFiles()` declares the settings keys this pack reads
(`RAILWAY_SETTINGS_KEYS`) so `meta verify` reports any unread key.

## One source for each fact

| Fact | From |
|---|---|
| What runs on each target | the delivery pack's placement (`estateTargets`) |
| Every variable, role, database and key name | the names contract (`namesContract`) and the settings' `variables` (`appVariables`). An app gets the same names here as under Compose and systemd |
| Each database's roles, schemas and grants | the delivery pack's provisioning script, copied byte for byte (`provisioningSql`) |
| The build and the process | the model's `build.*` and `runtime.process` (`readBuild`, `readProcesses`); `@healthCommand` is listed in `unexpressed.md` |
| The schedule | `app.job @schedule`, through the reader every platform pack shares (`readCron`); `@onMessages`, `@onEvents` and `@onFiles` are listed in `unexpressed.md` |
| The store each key is read from | the settings' secret stores (`resolveGeneratedStore`, `resolveAdoptedStore`), and a declared credential's own (`resolveCredentialStore`) |
| An API's address | a service in the same project by its private domain, one elsewhere by its public host, one outside the model by the settings' `addresses` |

## What is written

```
deploy/<platform>/
├── unexpressed.md                 what the files cannot hold, per project and environment, with the manual step
└── <project>/
    ├── .railway/railway.ts        the project, one branch per environment
    ├── deploy.sh                  bash deploy.sh <environment> [--first] [--yes] [--confirm-deletions=<hash>] [--redeploy]
    ├── sync-secrets.sh            checks required keys, skips missing optional keys, and copies each to Railway
    ├── provision.sh               sets up each database's roles, schemas and passwords
    ├── provision/<database>.sql   the delivery pack's script for each database
    ├── control.sh                 starts, stops, restarts and shows the services
    ├── rollback.sh                goes back to a release Railway still keeps
    └── doctor.sh                  keys, variables, the plan and the health paths, by name only
.claude/skills/<platform>-<project>/SKILL.md   how an agent deploys with them, and the rules it keeps
```

`sync-secrets.sh` is written when a service reads a key that Railway does not hold itself, `provision.sh` when
the project has a PostgreSQL database. Before copying any key, `sync-secrets.sh` checks every required key
name (for both environment/file and `keys-axi` readers) and stops with all missing names if any is absent;
missing optional keys are named and skipped, whether or not `loadKeys` is set.

**Confirming deletions and clean plans.** `deploy.sh` writes a pinned plan (`railway config plan --out`) and
applies that exact artifact (`railway config apply --plan`). If the plan output cannot be read, it stops
rather than guessing. When the plan deletes or destructively changes anything, each item is listed by kind
and name; at a terminal it asks a separate confirmation question, and without a terminal it stops and prints
`--confirm-deletions=<hash>` for that exact list (`--yes` alone never confirms deletions, and the option is
refused if the list changes). Only after confirmation does it pass `--confirm-destructive` for the pinned
plan. When the plan has nothing to change, `deploy.sh` skips `config apply` and continues to uploads and
`doctor.sh`, even without a terminal or `--yes`.

**An upload is deployed by `deploy.sh` alone.** A push deploys nothing for it, so `deploy.sh` uploads
it at every run, from the build's `@context` in the repository (the repository's root when there is
none), and names the checkout's commit in the deployment's message. If Railway marks an upload `SKIPPED`
(nothing to build, e.g. no watched files changed), `deploy.sh` reads the deployment status, ends the upload
step instead of hanging on `railway up --ci`, and continues to the remaining services and health checks.
`--redeploy` deploys the other services again; when every service is uploaded, `--redeploy` is omitted from
usage and refused with a reason.

| Model or settings | `.railway/railway.ts` |
|---|---|
| `githubRepo`, `branch`, `checkSuites`, the build's `@context` | `source: github(repo, { branch, rootDirectory, checkSuites })` |
| `build.image` and `tag` or `digest` | `source: image("<repository>:<tag>")` or `image("<repository>@<digest>")` |
| `build.* @watchInclude` / `@watchExclude` | `build.watchPatterns`, each exclusion with `!` |
| two services of one environment on one repository, and no watch declared | `build.watchPatterns`: a service with a root directory watches `/<dir>/**`; one built from the root watches `**` but the others' root directories ([watch paths](https://docs.railway.com/builds/build-configuration), [monorepos](https://docs.railway.com/guides/monorepo)) |
| `source: "upload"` | the service with no source, as Railway records an uploaded one; `deploy.sh` runs `railway up <build directory> --path-as-root --service <service> --ci` after each apply |
| `build.dockerfile @path`, `build.command @command` | `build.builder: "DOCKERFILE"` with `dockerfilePath`; `buildCommand` |
| the first `runtime.process` | `startCommand`, `healthcheckPath`, `healthcheckTimeout`, `restartPolicyType`, `drainingSeconds`, and `PORT` |
| `app.job @schedule` | `deploy.cronSchedule` |
| `hosts` | `domains`, each with the process's port |
| a public service with no `hosts` | nothing: `deploy.sh` gives it Railway's own free address ([below](#a-service-with-no-domain-of-its-own)) |
| target `region`, app `replicas` | `replicas`, per region when there is one |
| `resource.rdb` on `railway-postgres`, `resource.keyValue` on `railway-redis` | `postgres()`, `redis()` in the project |
| `resource.volume` that a role is granted (`grant.volume`) | `volume()` in the project, and `volumeMounts` on the one service that uses it ([volumes](#volumes)) |
| a secret variable | `preserve()`: Railway holds the value and the file never does |

**The file owns every variable of its services.** An apply deletes a variable it does not name, so a
variable an app needs that no grant or API gives it belongs under `variables` in the settings.

**A kept name is a kept service.** Railway matches services and databases by name.

## Adopting a project that already uses `railway.ts`

When a live Railway project already manages services under another named partial, `railway config plan`
with the generated file stops with `Cannot manage service "<name>": already managed by partial "<from>"`.

You have two choices:

- **Keep the existing partial name.** Set target `partial` in `.metaobjects/settings.json` to `<from>` so
  the generated file declares the same partial.
- **Move ownership to the new partial.** Railway can transfer partial ownership without touching the
  live services or their variables. Preview the exact addresses first, then run the transfer:

```bash
railway config partials transfer <from> <to> --dry-run
railway config partials transfer <from> <to>
```

Omit `--resource` to transfer everything `<from>` owns, or repeat `--resource <address>` (for example
`--resource service.api`) to move selected resources; pass `--yes` to run non-interactively. Then
re-plan and apply with the generated `deploy.sh`. Do not apply the old `railway.ts` afterwards: applying
an old named-partial configuration can reclaim released ownership.

**Going back.** Run the same command in reverse to hand ownership back to the original partial before
applying the old `railway.ts` again:

```bash
railway config partials transfer <to> <from> --dry-run
railway config partials transfer <to> <from>
```

## A service with no domain of its own

A public service whose environment names no `hosts` gets Railway's own free address (`….up.railway.app`). `deploy.sh`
asks for it with [`railway domain`](https://docs.railway.com/cli/domain) after the apply when the service has none,
prints it, and checks the health page there; `doctor.sh` and `control.sh status` check it there too. It is not in
`railway.ts`: Railway's documentation says that
[generated service domains are not part of that file](https://docs.railway.com/infrastructure-as-code/reference), so the
plan does not call it a difference. When a service stops being public the address stays, until you remove it by hand.

## Start, stop and look

`bash control.sh <environment> start|stop|restart|pause|resume|status|logs [<service>] [--follow]` runs what `deploy.sh`
deployed, through Railway's own commands. It needs `railway` (logged in), `jq` and `curl`. Exit 0 means the
services run and are healthy or the word worked, 1 that they do not, 2 wrong use or that Railway cannot do it.

`pause` and `resume` say that Railway cannot hold a pause, change nothing and exit 2: a push or a deploy starts
the service again, and a schedule cannot be switched off. `unexpressed.md` names each process marked `@pausable`.

Tried on Railway: `stop`, `status`, `logs`, `start` after `stop` (`deploymentRollback`, alone or
under a newer failed deployment), `start` after a crash (`railway redeploy` when newest), and
`restart` (`railway restart` with a time limit when newest, and `deploymentRestart` by id when a
newer failed deployment sits above the serving one). Not yet run on Railway: a `SLEEPING` release,
`deploymentRollback` on a crashed or sleeping release under a newer failed deployment (and its refusal path),
and the asynchronous `deploymentRestart` reporting; those have been tested against stand-ins only.

| Word | Runs | Notes |
|---|---|---|
| `stop` | [`railway down`](https://docs.railway.com/cli/down), which removes the latest successful deployment | No older deployment takes its place; the address answers 404 |
| `start` | Brings back the release that last came up, never an older one: [`deploymentRollback`](https://docs.railway.com/deployments/deployment-actions#rollback) after `stop` or after a crash or sleep under a newer failed deployment; `railway redeploy` when a crashed or sleeping release is newest. It names the release it started | If Railway no longer keeps the image, run `deploy.sh <environment> --redeploy` (without `--redeploy` where every service is uploaded). If Railway refuses `deploymentRollback` on a crashed or sleeping release under a newer failed deployment, `control.sh` fails rather than running with the failed version's variables and names `deploy.sh`. `SLEEPING` releases and `deploymentRollback` on a crashed release have not yet been run on Railway |
| `restart` | [`railway restart`](https://docs.railway.com/cli/restart) with a time limit (default 30 s, `RESTART_TIMEOUT`) when newest, then checks the health page; `deploymentRestart` by id when a newer failed deployment sits above the serving one; as `start` when nothing serves | CLI 5.91.2 hits the 30 s time limit before `control.sh` checks health and exits 0. When a newer failed deployment sits above the serving one, `restart` does not wait: Railway's `deploymentRestart` runs asynchronously in place without changing the deployment record and exposes no documented field that tells the old process from the new one, so `control.sh` does not poll the old process's health page and instead reports that the restart was asked for and may still be running (this reporting has not yet been run on Railway) |
| `status` | [`railway deployment list`](https://docs.railway.com/cli/deployment), then the health page of each public service | |
| `logs` | [`railway logs`](https://docs.railway.com/cli/logs); `--follow` takes one service at a time | |

- **`status` and `logs` change nothing on Railway.** Like the other scripts, they link this directory to the
  project and environment first, which the `railway` CLI records on your machine.
- **A push to a connected branch is a deploy**, so it starts a stopped service again.
- **The stop time** (`@drainSeconds`, Railway's `drainingSeconds`) is documented for a deployment that a new one
  replaces. Railway does not say whether `down` and `restart` keep to it.
- **A scheduled job**: `stop` removes its deployment, and Railway does not document what that does to its
  schedule. `restart` leaves a job alone. Look at `status`.
- **The project's databases and caches** are left alone by every word.

## Go back a version

- With only the environment, it starts the release before the running one; again goes further back.
- `--list` shows the release that runs, and those there are to go back to.
- `<version>` is also a commit, or the id Railway gives the deployment.

```bash
bash rollback.sh <environment>
bash rollback.sh <environment> --list
bash rollback.sh <environment> <version>
```

With no name it starts the newest release that ran before the running one first did, was healthy, and whose latest
deployment did not fail. A release was healthy when one of its deployments runs or sleeps, or was removed without
`meta.failedReason`; a crashed or failed deployment does not show that, and does not undo it.
A `deploy.sh` of an older commit looks the same to Railway as a rollback to it, so the releases deployed in between are
not chosen: name one to go to it.

With several services, name one with `--service <service>`. It uses Railway's own
[rollback](https://docs.railway.com/deployments/deployment-actions#rollback), through `deploymentRollback` of its public
API: Railway starts the older image with the variables it had then, and builds nothing. Then it waits for the health
page. Exit 0 means that the older release runs and is healthy, 1 that it does not or that there is none, 2 wrong use.

- **Railway keeps an old image for some time only**, by your plan
  ([image retention](https://docs.railway.com/pricing/plans#image-retention-policy)). For an older release, check out
  its commit and run `deploy.sh`.
- **The next deploy brings the newer release back**, a push to a connected branch included.
- **An update that fails its health check never takes over** on Railway, so nothing has to go back by itself. A service
  with a volume is the exception: Railway stops the old one first.

**When an update changed a table.** A rollback changes code only: the database schema stays as the migration left it. So write each migration so that the
version before it still runs: add a column or a table in one release, and rename or drop the old one only in a later
release, once you will not go back past the one that stopped using it. Back up the database before
a migration that renames or drops something. If the older release cannot use the database, deploy the newer one again.

## Trial and what is not yet run on Railway

**Run on Railway:** first deployment (including `deploy.sh --first` moving a newly created empty
database to a `region` and assigning Railway's free address), update, failed update (leaving the
previous release serving), going back (unnamed and by version, with `rollback.sh` skipping removed
deployments with `meta.failedReason`), `control.sh stop`, `start` after `stop` (alone and under a
newer failed deployment), `start` after a crash (`railway redeploy` when newest), `control.sh
restart` with its time limit and `deploymentRestart` by id under a newer failed deployment,
`status`, `logs`, keys, Redis, several apps in one project, and proof that neither `railway redeploy` nor `deploymentRedeploy` copies
`meta.failedReason` from the deployment before.

**Not yet run on Railway:** confirming deletions in `deploy.sh` (terminal confirmation and
`--confirm-deletions=<hash>` against a pinned `--out`/`--plan` apply), skipping `config apply` when a
plan has no changes, ending a `SKIPPED` upload without hanging, pre-checking all required keys and
skipping missing optional keys in `sync-secrets.sh`, refusing `--redeploy` on upload-only environments,
`control.sh start` using `deploymentRollback` on a crashed or sleeping
release under a newer failed deployment (and its refusal path if Railway will not roll it back),
the asynchronous `deploymentRestart` reporting in `control.sh restart`, a `SLEEPING` release,
`provision.sh` printing the last SSH error on a real SSH failure, a service from GitHub or from an
image, a domain name of your own, a volume on an app, scheduled jobs, and going back over a changed table.

## Schedules

Railway's [cron jobs](https://docs.railway.com/cron-jobs) take a five-field expression in UTC
([`deploy.cronSchedule`](https://docs.railway.com/config-as-code/reference)) and start runs no less
than five minutes apart. A schedule with runs closer than that, across the hour included (`*/7` runs
at :56 and :00), or one cron reads more than one way, is refused (`ERR_RAILWAY_SCHEDULE`). Any
`@timeZone` other than `UTC` is refused (`ERR_RAILWAY_SCHEDULE`) because Railway runs schedules in
UTC only. Railway may start a run some minutes late and skips one that is due while the last is
still going; `unexpressed.md` says so for each job.

## Which release is running

Each service has the same variables the systemd pack records: `RELEASE_PROJECT`, `RELEASE_APP` and
`RELEASE_ENVIRONMENT` always, and `RELEASE_VERSION`, `RELEASE_COMMIT` and `RELEASE_REPOSITORY` as far
as Railway knows them:

| Source | Version | Commit | Repository |
|---|---|---|---|
| GitHub | the commit | Railway's `RAILWAY_GIT_COMMIT_SHA`, empty unless a push started the deployment | yes |
| image | the tag | listed: read the image's labels | listed |
| upload (`railway up`) | set by `deploy.sh` | set by `deploy.sh` | set by `deploy.sh` |

Before each upload `deploy.sh` sets `RELEASE_COMMIT`, `RELEASE_VERSION`, `RELEASE_CREATED`,
`RELEASE_REPOSITORY` and `RELEASE_MODEL` on the service, as
[`deploy/stamp.sh`](../delivery/README.md#the-record-of-what-is-deployed) reads them from the checkout, and
names the version and commit in the deployment's message; `railway.ts` names those variables with
`preserve()`, so an apply keeps them. For production it refuses a checkout with uncommitted changes, and with
`requireReleaseTag` a commit no tag names. Railway pulls an image itself, so `deploy.sh` cannot see how that
image was built, and `unexpressed.md` says so: pin its `digest`.

The upload record was tried on Railway after deployments and rollbacks (running `railway redeploy`
by hand after a rollback, or calling `deploymentRedeploy` under a failed upload, leaves the other
release's variables; for a crashed or sleeping release under a failed upload the generated scripts
use `deploymentRollback` instead and refuse rather than falling back silently, though that has not
yet been run on Railway). The tests also read the generated files as text and run `deploy.sh`
with a stand-in `railway`.

When a service was deployed is in Railway's deployment history; `RELEASE_CREATED` is the commit's time.

`RELEASE_DEPLOY_COMMIT` is always listed: naming the deploying repository's commit in the file would
change the file at every commit.

## Sending the metadata snapshot

When the settings name a `snapshotServer`, `deploy.sh` ends by sending the
[metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
to it. A failure there is a warning and never a failed deployment.

## Cache grants are not enforced here

Railway's Redis gives every app its one login, which reads and writes every key. A `grant.keyValue`'s
key prefix and access (`read`, `readWrite`) therefore limit nothing on Railway, and `unexpressed.md`
names each role this is true of. Where the limit matters, give the role a cache of its own, or run the
cache where its grants are enforced (the compose pack's Valkey; see
[what a cache grant limits](../compose/README.md#what-a-cache-grant-limits)).

## Volumes

A `grant.volume` on the role an app runs as mounts the volume on that app's service, and the app reads
the path from `<VOLUME>_PATH`:

```ts
const volumes = {
  // resource.volume Shop.uploads
  "shop-uploads": volume("shop-uploads", { region: "europe-west4-drams3a", sizeMB: 10240 }),
};
// on the service of Shop.api
volumeMounts: {
  "/mnt/uploads": volumes["shop-uploads"],
},
```

Railway mounts [a volume](https://docs.railway.com/volumes/reference) on one service, gives a service one
volume, and runs one copy of a service that has one. So the pack refuses (`ERR_RAILWAY_VOLUME`):

- two apps that use one volume in an environment,
- one app that uses two volumes,
- more than one of an app's `replicas`, when the app uses a volume.

Let one app own the files and serve them to the others, keep them in a `resource.objectStore`, or place the
apps on a target where they share a directory (Compose, systemd).

- **`access: read` is not enforced.** Railway has no read-only mount. `unexpressed.md` names each app this is true of.
- **Each deploy has a short downtime**, also with a health check: Railway stops the old deployment first.
- **The directory belongs to root.** For an image that runs as another account, set the variable
  `RAILWAY_RUN_UID` to `"0"` under the app's `variables`.
- **Backups are turned on by hand**, in the service's Backups tab: Daily, Weekly or Monthly. The pinned SDK
  (3.17.0) accepts a volume's `backupSchedules` and sends nothing, so the file does not write it.
  `unexpressed.md` names the one nearest to `backupSchedule`.
- **An existing volume** (`provision: "existing"`) is not declared or mounted. Attach it by hand at the path in
  `unexpressed.md`.
- **A volume no app uses** is not declared.
- **A volume on a scheduled service (`app.job @schedule`) has not been tried on Railway.** Its documentation says
  nothing against it.

**Coming from a volume you made by hand?** Run `railway config pull` in a directory of its own, and set the
volume's `name` and `mountPath` to what it shows before you apply. Otherwise the plan makes a new, empty volume
and detaches yours. Read the plan: Railway marks a detached, deleted or smaller volume as destructive.

## Not expressed

`unexpressed.md` gives each of these with the manual step: a database's version, memory and backups; a
resource Railway does not run (a queue, a bucket, a database on another product), whose variables are
set by hand; a volume's backups and its read-only access ([volumes](#volumes)); an app's second process; an `app.client`; a
DNS record; a key in a store no script reads.

## Refusals

Every case is listed at once.

| Code | When |
|---|---|
| `ERR_RAILWAY_SETTING` | A target with no `project`, a partial name Railway refuses, or a setting whose value Railway could not use (`githubRepo` that is not `owner/name`, `replicas` that is not a whole number, a volume's `sizeMB` that is not one, a `product` on a volume, a `source` that is not `repo` or `upload`, an upload that also names a repository, `repo` with no repository, a `source` for an image) |
| `ERR_RAILWAY_VOLUME` | A volume two apps use, an app with two volumes, or several copies of an app with a volume ([volumes](#volumes)) |
| `ERR_RAILWAY_SCHEDULE` | A schedule Railway cannot keep |
| `ERR_RAILWAY_NAME_CLASH` | Two things would be one service, one volume, one environment or one directory |

The names contract's `ERR_NAMES_CLASH`, the provisioning script's refusals and the settings rules of
the delivery pack reach the generator unchanged. A model with no object is not generated at all by
`meta gen`.

## Tests

`bun test` in `typescript/` holds three golden trees to the generator: Quillhaven under setup B (the
delivery pack's corpus) and this pack's own [`switchyard`](fixtures/switchyard/) and
[`tollbridge`](fixtures/tollbridge/) fixtures (a database, a cache, a volume, an upload and two
services on one repository; its `names.json` is byte-identical under its Railway, Compose and systemd
settings). It compiles
each `railway.ts`, runs `bash -n` and ShellCheck on every script, runs the scripts with secrets from the environment and from `keys-axi`, against stand-ins
for `railway`, `keys-axi`, `npm` and `curl` (`rollback.sh` and the free address included, also with a snapshot server that answers and one that is down), and checks that an app has the same variables under
Compose, systemd and Railway. Nothing in the tests reaches Railway: no generated file has been applied
to a real project by them. The compile check uses a hand-written copy of the part of the `railway`
3.17.0 types the file uses (`typescript/test/railway-iac.d.ts`).
