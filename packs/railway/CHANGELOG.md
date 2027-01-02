# Changelog: railway pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [Unreleased]

- **Fixed: a `resource.rdb` with `product: "sqlite"` drops `<RESOURCE>_HOST`, `<RESOURCE>_PORT`, `<RESOURCE>_USERNAME`, and `<RESOURCE>_PASSWORD`** (passing the target to `appVariables` so platform defaults resolve too), keeping only `<RESOURCE>_NAME`. An app using a SQLite file loses those four variables (which nothing read) and is no longer asked for a database password key.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Fixed: `provision.sh` stops on the first `signup_required` refusal** from Railway's SSH gateway instead of retrying for 300 seconds, and explains that an `IdentityAgent` in `~/.ssh/config` takes precedence over `SSH_AUTH_SOCK`.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Fixed: `deploy.sh` accepts only the documented `--confirm-deletions=<hash>` spelling**, rejecting the undocumented space-separated `--confirm-deletions <hash>` form.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Docs:** Added a section in `README.md` on adopting a project that already uses `railway.ts` (`railway config partials transfer <from> <to> [--dry-run]` and reversing it), and moved Redis and several apps in one project off the not-yet-run list.

## [0.2.0] (preview)

- **Fixed: `deploy.sh` confirms deletions itself.** When the saved plan deletes or destructively changes anything, it lists each item and asks for a yes for exactly that list; without a terminal it prints `--confirm-deletions=<hash>` to pass. `--yes` alone never confirms deletions. A plan with nothing to change skips `config apply` and continues to uploads and health checks. An upload Railway marks `SKIPPED` ends the upload step instead of hanging. `sync-secrets.sh` checks every required key name before copying and names and skips missing optional keys. `--redeploy` is left out of usage and refused, with a reason, when every service is uploaded.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.** Tested against stand-ins; not yet re-run on Railway.
- **New: `rollback.sh`.** `bash rollback.sh <environment> [<version, commit or id> | --list] [--service <service>]` uses Railway's own rollback,
  which starts the older image with the variables it had. With no name it takes the release before the running one that was
  healthy and whose latest deployment did not fail; `--list` offers only releases that were healthy (running, sleeping, or removed without `meta.failedReason`).
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Fixed: `deploy.sh --first` with a `region` and apply errors.** When Railway creates a new database in its default region first and fails the multi-region apply, `deploy.sh --first` moves only databases it just created in that run (never an existing database) and prints Railway's own `environmentPatches` error on a failed apply. Tested against stand-ins; not yet re-run on Railway.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Fixed: `control.sh start` after `stop` and `control.sh restart` hang.** `start` and `restart` bring back the release that last came up, never an older one: after `stop`, `start` uses `deploymentRollback` on the newest healthy release instead of `railway redeploy` (which finds no deployment after `railway down`); a crashed or sleeping release is redeployed itself (`railway redeploy` when newest, or `deploymentRedeploy` by id when a newer failed deployment sits ahead of it); `restart` puts a time limit (`RESTART_TIMEOUT`, default 30 s) on `railway restart` (or calls `deploymentRestart` by id when a newer failed deployment sits ahead of the running one) and then checks the health page and prints what it found. Tested against stand-ins; not yet re-run on Railway.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Fixed: `provision.sh` prints the last `railway ssh` error** when waiting for a database connection times out.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **A public service with no host name in the settings gets Railway's own free address.** `deploy.sh` asks for it, prints it and
  checks the health page there; `doctor.sh` and `control.sh status` do too. The plan does not call it a difference.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Requires `pack-delivery` 0.2** (`>=0.2.0 <0.3.0`) and `pack-config` 0.2. Upgrade the packs you use together.
- **New: a service can check its keys before it starts.** Set `"loadKeys": true` on the app: its start command stops when a key it needs is not
  set on Railway, and names it. See [an app that gets its own keys](../../docs/features/deployments.md#an-app-that-gets-its-own-keys).
  A project that does not set it gets the same files as before.
- **New: the scripts can read keys from a private file**, with `"reader": "file"` on an `env-file` store.
- **Fixed: `sync-secrets.sh <environment> --dry-run` says what the real run does.** It now reads the private file as the real run does, and says which keys
  would be copied, which optional ones are not set and skipped, and at which missing one the run would stop. Before, it said of a key that was not set that it would be copied.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

## [0.1.0] (preview)

The first version on npm: `npm install --save-dev @metaobjectsdev/pack-railway`. The entries below also say what changed since the
test builds (`0.1.0-rc.N`).

- **The scripts read secrets from the environment.** `deploy.sh`, `sync-secrets.sh`, `doctor.sh` and the others read each key from the
  environment variable of its name, and no longer need the `keys-axi` tool. `"reader": "keys-axi"` on an Infisical store
  keeps the scripts of the test builds. See [secrets](../../docs/features/deployments.md#secrets).
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **Requires core 1.4 (`>=1.4.0 <2.0.0`).** The range of the first test builds was `>=1.3.0 <2.0.0`.
  Upgrading: move every pack you use in the same change as core. `pack-config` `0.1.0-rc.1` does not load on core 1.4.

- **Refused: `app.job @timeZone` other than `UTC` (`ERR_RAILWAY_SCHEDULE`).** Railway runs schedules in UTC only.

- **An app's volume is mounted.** A `grant.volume` on the role an app runs as declares the volume in `railway.ts`,
  mounts it on the app's service at `/mnt/<volume>` and sets `<VOLUME>_PATH`. `mountPath` changes the path, `sizeMB`
  the size and `name` the volume's name. Two apps on one volume, two volumes on one app and several copies of an app
  with a volume are refused (`ERR_RAILWAY_VOLUME`), because Railway has no form for them. Read-only access and backup
  schedules are listed in `unexpressed.md`. **If you made the volume by hand, set `name` and `mountPath` to what
  `railway config pull` shows before you apply**, or the plan replaces it with an empty one
  ([volumes](README.md#volumes)). A volume with no grant is still only listed, in new words. Tested against the types and the code
  of the pinned SDK; Railway itself was not contacted.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **`runtime.process @healthCommand` and job triggers (`@onMessages`, `@onEvents`, `@onFiles`) are listed in `unexpressed.md`.**

- **`control.sh pause` and `resume` say that Railway cannot hold a pause**, change nothing and exit 2.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **An uploaded app is told its release.** `deploy.sh` sets the commit, version, commit time, repository and
  model hash on the service before each `railway up`, and names the version in the deployment's message. For
  production it refuses a checkout with uncommitted changes, and with `requireReleaseTag` a commit no tag names, so
  it now needs a git checkout or the `RELEASE_*` variables. An image may be named by `digest`. Tested as text and with a stand-in
  `railway`; Railway itself was not contacted.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **New: `control.sh`.** `start`, `stop`, `restart`, `status` and `logs` for the services of a project, through
  Railway's own commands. They follow its documentation and have not been tried on Railway.

- **`deploy.sh` can send the metadata snapshot.** When the settings have a `snapshotServer`, the last step
  sends the [metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
  to it once the deployment has succeeded. Whatever goes wrong there is a warning, and the script still
  succeeds. Without the setting no file changes.

- **New: `source` per app (plan row W2).** `"upload"` sends the app's build directory with `railway up`
  from `deploy.sh` at every run, and declares the service with no source, as Railway records an uploaded
  one; `"repo"` keeps the GitHub autodeploy. An upload with a `githubRepo`, `repo` without one, or a
  `source` on an image is refused (`ERR_RAILWAY_SETTING`).
- **New: services that share one repository watch their own folders.** With no `@watchInclude` declared,
  a service with a root directory watches `/<dir>/**`, and one built from the repository's root watches
  everything but the others' root directories, so a change in one folder no longer redeploys the others.
  Generated-output change: the switchyard golden's root-built services gain `watchPatterns`.
- **A volume is listed with its manual step** instead of the product error it got before: Railway mounts
  a volume on one service at a path, and the model names neither.

- **A declared credential's key and store (ADR-0070 Amendment 3).** An API credential is read under the key
  name the settings give its credential, else the derived `<SYSTEM>_<CREDENTIAL>`, from the credential's
  own store when the settings name one. Switchyard declares `timetableApiKey` and keeps it as
  `TIMETABLE_API_KEY`; a plain key name can be copied from Infisical, so `sync-secrets.sh` and
  `doctor.sh` now carry it and `unexpressed.md` no longer lists it.
- **Breaking: Railway is generated from the one deploy model (plan row W1).** `railwayFiles()` reads
  `deployment.system` and `deployment.app`, the settings' placement, the names contract, the grants
  and the settings' secret stores, as the compose and systemd packs do. `deployment.railway` is
  retired: a model that still has one fails to load with an error that names what replaces it and
  points here. The pack registers no vocabulary and requires the delivery and config packs only.

  Also removed: the six single-file generators (`railwayTsFile()`, `railwayUnexpressedFile()`,
  `railwaySyncSecretsScript()`, `railwayDeployScript()`, `railwayDoctorScript()`,
  `railwayDeploySkill()`) and the options `project` and `partial`. `railwayFiles({ dir?, target? })`
  writes the whole tree, one directory per project.
- **New: databases and caches.** A `resource.rdb` on `railway-postgres` and a `resource.keyValue` on
  `railway-redis` are declared in the project, and `provision.sh` gives each role its own PostgreSQL
  login from the grants.
- **New: each service says which release it is**, in the `RELEASE_` variables the systemd pack writes.
- **New: a schedule Railway cannot keep is refused** (`ERR_RAILWAY_SCHEDULE`).
- **New: the build's `@context` becomes the service's root directory.** It used to be listed as
  unexpressed.

### Moving off `deployment.railway`

These steps keep the running services. Do one Railway project at a time. `railway config plan` is
read-only; nothing changes on Railway before step 9
and no service changes before step 11.

1. **Write down what Railway has.** For each environment, keep the service and database names, the name
   in `export const partial = "..."` of the old `.railway/railway.ts`, and the variable **names** of
   each service (`railway variable list --service <service> --environment <environment> --json | jq -r
   'keys[]'`, which prints no value).
2. **Say what runs where.** Replace every `deployment.railway` with one `deployment.system` per system
   and environment (`@environment`, `@locations`), and a `deployment.app` only for an app that differs.
   An app with no deployment of its own runs wherever its system does, so `@app` goes. An abstract
   base shared by the environments goes too: what the environments share is in the model once.
3. **Move each attribute to the settings** (`.metaobjects/settings.json`):

   | `deployment.railway` | Now |
   |---|---|
   | `@project`, `@region` | `project`, `region` of a target whose platform has `"emitter": "railway-ts"` |
   | `@service` | `environments.<Env>.apps.<app>.service` |
   | `@repo`, `@branch`, `@checkSuites`, `@replicas` | `githubRepo`, `branch`, `checkSuites`, `replicas` in the same place |
   | `@image` | `build.image @repository` on the app, and `tag` in the same place |
   | `@domains` | `environments.<Env>.hosts.<app>` |
   | `@secrets` (a `vault.infisical` with its `scope.env`) | `secrets.stores`, with `secrets.generated` or `secrets.targets` for passwords the estate makes and `secrets.adopted` for keys somebody else issued. Where each environment has its own: `environments.<Env>.secrets.adopted` |
   | `value.literal` | `environments.<Env>.variables.<app>.<NAME>` |
   | `value.ref` to a database or cache | nothing to write: the app's role grants give it the variables |
   | `value.ref` to another app | a `grant.api` on the app's role: it gives `<API>_ADDRESS` |
   | the `partial` option | `partial` on the target |

4. **Move the resources and what apps use.** `resource.database` is core's `resource.rdb`,
   `resource.cache` is `resource.keyValue` with `@volatile: true`, `resource.bucket` is
   `resource.objectStore`. `@engine` and `@version` become `product` and `version` under
   `resourceDefaults` (`railway-postgres`, `railway-redis`). `@managedBy: external` becomes a product
   Railway does not run. `@needs` becomes a role (`@runsAs`) with a grant on each resource. `@settings`
   goes: the names contract gives an app its variables, and the rest are in step 6.
5. **Keep the names.** Set `service` for every app whose Railway service is not called `<system>-<app>`,
   and `resources.<resource>.service` for a database that is not called `<system>-<resource>`. Set the
   target's `partial` to the old name. A different name is a new, empty service or database.
6. **Name every variable the file would otherwise delete.** The file owns all variables of its
   services, where the old one could leave them alone (`managed: false`). Compare step 1's names with
   the new file's. Each one left over is either a name the names contract changed (`DATABASE_URL` is now
   `<RESOURCE>_HOST`, `_PORT`, `_NAME`, `_USERNAME` and `_PASSWORD`), which the app's code has to read,
   or one of the app's own, which goes under `variables`: a value as it is, a secret as
   `{ "key": "<its name in the store>" }`. Never put a secret's value in the settings file.
7. **Generate and read.** Run `meta gen`. Delete the old `.railway/railway.ts`, `deploy/deploy.sh`,
   `deploy/doctor.sh`, `deploy/sync-secrets.sh`, `deploy/unexpressed.md` and `.claude/skills/deploy/`.
   Read `deploy/<platform>/unexpressed.md`: each line is a step or a limit.
8. **Plan, and stop on a deletion.** In `deploy/<platform>/<project>/`, after
   `npm install --no-save --prefix .railway railway@3.17.0`, run `railway config plan` against
   the environment. A deleted service or database is a wrong name (step 5). A deleted variable is step 6.
   Railway refuses a destructive apply without `--confirm-destructive`; never pass it to get past this.
9. **Put the new keys in their store.** `bash doctor.sh <environment>` names each key that is missing. A
   database login's password is made by `provision.sh --passwords` where Railway is the store, and
   otherwise has to be in the store first.
10. **Move an existing database's data.** The app now connects to the model's database
    (`<system>_<resource>`), and the data is in the one Railway's template made (`PGDATABASE`). Run
    `bash provision.sh <environment> --passwords`, which creates the new database, roles and
    logins on the same server and leaves the old database alone. Then stop the app's writes and copy:
    `pg_dump --no-owner --no-privileges -d "$PGDATABASE"`, restored with psql into the new database
    after `SET ROLE <the role that owns the database>`, so that the role owns the tables. Keep the old
    database until the app has run on the new one.
11. **Deploy one environment, a staging one first**, with an app version that reads the new variable
    names: `bash deploy.sh <environment> --redeploy`. It copies the keys, plans, asks, applies, deploys
    and runs the doctor. An app that fails its health check leaves Railway's previous deployment serving.

**Not carried over.** MySQL and MongoDB references (`value.ref` gave their URLs): neither is a product
this pack declares, so such a database is listed and its variables are set by hand. A file that leaves
its services' variables unmanaged. A single connection URL: the names contract gives its parts.
