# Changelog: compose pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [Unreleased]

- **Fixed: a `resource.rdb` with `product: "sqlite"` drops `<RESOURCE>_HOST`, `<RESOURCE>_PORT`, `<RESOURCE>_USERNAME`, and `<RESOURCE>_PASSWORD`** (passing the target to `appVariables` so platform defaults resolve too), keeping only `<RESOURCE>_NAME`. An app using a SQLite file loses those four variables (which nothing read) and is no longer asked for a database password key.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

## [0.2.0]

- **The pack is `stable`** ([Stability labels](../../docs/features/stability-labels.md)). Miniflux was deployed with it, updated and rolled back.
- **`deploy.sh` goes back by itself.** It keeps each release that passed its health checks, the last five. When a new one does
  not start or is not healthy, it starts the last good one again, waits until that is healthy, names both and exits 1.
  With no earlier good release it says so and leaves what it started, as before.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **New: `rollback.sh`.** `bash rollback.sh [<version, commit or image> | --list]` goes back to a kept release by hand. With no name it
  starts the newest good release that does not run now and that no rollback has left. It builds and
  migrates nothing. The project's `README.md` says how to go back when the newer release changed a table.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Going back only starts a release that was checked.** A release first deployed while `control.sh pause` holds a process with a check is not
  kept as good, and `deploy.sh` says so: deploy it once more after `resume`. A release that was good before the pause stays good.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **A try to go back that stops before it starts anything changes nothing**, as with a variable that is not set or an image that cannot
  be fetched: the next try starts the same release. `deploy.sh` checks the variables too before it changes an app.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Every command block in the READMEs pastes whole into bash and zsh**: what stood behind a command stands above the block.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- Releases deployed before this version are not kept: the first `deploy.sh` that passes keeps the first one.
- **Requires `pack-delivery` 0.2** (`>=0.2.0 <0.3.0`). Upgrade the packs you use together.
- **New: a container can get its app's own keys when it starts.** Set `"loadKeys": true` on the app: `deploy.sh` then needs the login of the
  key store and none of the app's keys. New error `ERR_COMPOSE_KEYS`. See [an app that gets its own keys](../../docs/features/deployments.md#an-app-that-gets-its-own-keys).
  A project that does not set it gets the same files as before.

## [0.1.0] (preview)

The first version on npm: `npm install --save-dev @metaobjectsdev/pack-compose`. The entries below also say what changed since the
test builds (`0.1.0-rc.N`).

- **The metadata snapshot's token is read from the environment**, from the variable `snapshotServer.key` names. `"reader": "keys-axi"`
  on its store keeps the step of the test builds.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **Requires core 1.4 (`>=1.4.0 <2.0.0`).** The range of the first test builds was `>=1.3.0 <2.0.0`.
  Upgrading: move every pack you use in the same change as core. `pack-config` `0.1.0-rc.1` does not load on core 1.4.

- **Scheduled jobs report `@timeZone`.** When `app.job @timeZone` is set, the Compose comment and
  `unexpressed.md` print the job's time zone beside its schedule.

- **Volumes are mounted.** Every service and job whose role has a `grant.volume` mounts the volume and reads its
  path from `<VOLUME>_PATH`; `access: read` mounts it read only. `mountPath` changes the path. An existing volume is
  mounted as an external Docker volume, or from `hostPath`. Volume names do not change, so existing data stays
  attached. New refusal: `ERR_COMPOSE_VOLUME`, also for a volume whose settings name a `product`: remove it.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **New: `runtime.process @healthCommand` and job-trigger notes.** A process with `@healthCommand` gets a Docker
  `healthcheck` (`test: ["CMD", ...]`), and `deploy.sh` and `control.sh` wait for Docker's health status to reach
  `healthy`. Job triggers (`@onMessages`, `@onEvents`, `@onFiles`) are listed in `unexpressed.md`.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **New: `control.sh pause` and `resume`.** They hold the processes marked `@pausable`, through a deploy, a
  rollback and a reboot. `resume` starts them on the current release. A marked job is named as not held.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **A running app shows its record.** Every service has labels that say what it is (system, app, environment,
  deployment), and the new `build.sh` labels an app's image with its repository, commit, version, commit time
  and model hash. `sh deploy/stamp.sh show compose <project>` prints both for each container, running or stopped,
  with when the container was created (`deployed`).
  `deploy.sh` runs each image by its digest, so a tag moved later changes nothing until the next deployment, and
  the new `digest` setting pins it in `compose.yaml`. For production, `build.sh` and `deploy.sh` refuse uncommitted
  changes and `deploy.sh` refuses an image built from them. `RELEASE_VERSION` no longer starts with a tag's `v`.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **New: `control.sh`.** `start`, `stop`, `restart`, `status` and `logs` for the apps of a project, or for one
  process. A stopped app stays stopped after a reboot, until `start` or the next deploy. It uses the health check
  of `deploy.sh`, leaves databases and caches alone, and needs no MetaObjects and no Node.
- **Refused: a name that a service or a script cannot carry** (`ERR_COMPOSE_SERVICE_CLASH`), such as a process
  called `$(reboot)`.

- **The processes of an app.** Each `runtime.process` of an app is a service of its own, from the app's one
  image, with its start command, its port on 127.0.0.1, its stop time (`stop_grace_period`) and its
  restart rule; before, all of them were dropped without a word. `deploy.sh` waits for each one's health page, which it
  asks with `curl` on the machine Docker runs on, so the image needs no program for it, or for the process to
  stay up when it has no page. One that is not healthy in time ends the script, which names the service.
  What Compose keeps in part or not at all is in `unexpressed.md`. Generated-output change for an app that
  declares a process: it is restarted by its own rule (`always`, also when it gives none, stays
  `unless-stopped`), and its port is published. A project whose apps declare none does not change.

- **`deploy.sh` can send the metadata snapshot.** When the settings have a `snapshotServer`, the last step
  sends the [metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
  to it once the deployment has succeeded. Whatever goes wrong there is a warning, and the script still
  succeeds. Without the setting no file changes.

- **`deploy.sh`, and the release variables.** Each project gains a `deploy.sh`, which the pack did not
  write before: it runs `provision.sh` when there is one, then `docker compose up -d`, waits for the
  services that keep running, and keeps a failing step's exit status. Each app in `compose.yaml` (and `compose.test.yaml`) now has the seven
  `RELEASE_*` variables the other deploy packs set: the project, app and environment are written, and
  `deploy.sh` sets the version, commit, repository and deploy commit from the checkout. Generated-output
  change: every project's files change once. `provision.sh` and `docker compose up -d` by hand work as before.
- **A declared credential's key and store (ADR-0070 Amendment 3).** An API credential's variable takes the
  key name the settings give its credential (`credentials.<pkg::System.credential>.key`), else the derived
  `<SYSTEM>_<CREDENTIAL>`, and the README's "Kept in" names the credential's own store when the settings
  give one. Generated-output change: the Quillhaven goldens change only on the credential lines.
- **First version: Compose, one site (plan row C1).** `composeFiles()` writes a Docker Compose
  project per environment, system and target for every target whose platform's `emitter` is
  `compose`: PostgreSQL for `resource.rdb`, Valkey for `resource.keyValue`, a named volume for
  `resource.volume`, and each `app.service` and `app.job` with the names contract's variables.
  `provision.sh` runs the delivery pack's provisioning script for each database, sets each login's
  password, and creates a Valkey user per role granted on each cache, reading every password from
  the environment. `README.md` lists each project's variables with the secret store the settings
  keep them in; `unexpressed.md` lists what one site does not carry. Two services that would share a
  name are refused (`ERR_COMPOSE_SERVICE_CLASH`).
- **A throwaway test stack (plan row T1).** An environment declared `purpose: test` and
  `lifespan: ephemeral` also gets `compose.test.yaml`: the same services, variables and
  `provision.sh`, with data on a size-capped tmpfs, PostgreSQL's durability off and each database
  and cache port on 127.0.0.1. Every other environment's files are unchanged. The new `estate` lane
  of `scripts/ci-local.sh` starts each generated test stack on Docker, waits until it is healthy and
  removes it.
- **The test stacks are tried against the model (plan row T2).** The `estate` lane runs migrations as the
  owner, tries every declared role on what its grants allow and refuse, in PostgreSQL and Valkey, runs an
  export job that refreshes and reads a materialized view, checks a volume, and runs `provision.sh` again
  to show it changes nothing.
- **An app's own variables (plan row W1).** `environments.<Env>.variables.<app>` in the settings joins the
  names contract's variables in `compose.yaml` and `README.md`: a plain value is written, and
  `{ "key": "..." }` is a required variable whose value comes from the adopted store, which an
  environment may now name for itself (`environments.<Env>.secrets.adopted`). Nothing changes for
  settings that have neither.
- **Fixed: a cache role that writes one key prefix could also write one it was only granted to read.** The
  read-only prefix is now `%R~<prefix>*` in `provision.sh`. A role whose grants all have one access gets
  the same line as before.
