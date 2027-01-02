# Changelog: systemd pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [Unreleased]

- **Fixed: `deploy.sh` backs up a SQLite database before every migration**, running the resource's own `backup.sh` before the migration unit just as it does for PostgreSQL. When the file does not exist yet on first deployment `backup.sh` exits 0; when the backup fails the deployment stops before migrating; `backupDays: 0` skips the backup. Both `system` and `user` scopes keep the file's owner unchanged.
- **Fixed: an app with a SQLite database (`product: "sqlite"`) no longer receives `<RESOURCE>_HOST`, `<RESOURCE>_PORT`, `<RESOURCE>_USERNAME`, or `<RESOURCE>_PASSWORD`** (which nothing read, because a SQLite file has no server, port, login, or password), keeping only `<RESOURCE>_NAME`. Neither `app.env`, `load-keys.sh`, nor the generated README asks for those variables or a database password key; PostgreSQL output is unchanged.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Fixed: a `@healthCommand` wait with `loadKeys` loads keys once per wait** instead of logging in and fetching every key on each
  one-second check. Each check keeps its 5-second limit, receives the loaded keys in its environment, and writes no secret to a file,
  log or command line.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Fixed: an app with no `migrate` setting gets no migration wording** in its generated `README.md`, `deploy.sh`, `rollback.sh`, and
  `host.sh`. Apps with a `migrate` setting keep all migration steps and rollback notes unchanged.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **Fixed: `deploy.sh` copies `release/` aside before running `BUILD_COMMAND`.** A build command that tidies the exported source folder (for example removing `deploy/`) no longer removes `release/` before `deploy.sh` copies it into `.release`.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **New: scripts of your own around the database change.** The app's settings `beforeMigrate` and `afterMigrate` name scripts of your repository.
  `deploy.sh` runs them in that order, with the app's own variables and keys. One that fails stops the deployment, and the message says which one it was
  and whether the database has been changed. See [scripts around the database change](README.md#scripts-around-the-database-change).
  A project that sets none of them gets the same files as before.
- **New: going back stops when the database has moved on.** With `appliedMigrations` and `knownMigrations` set, `rollback.sh`, and `deploy.sh` after a failed
  start, change nothing when the database has a change the older release does not know. They name it and say what can be done instead. After a failed start
  the app then stays down, and the last line `deploy.sh` prints says so and names the command to run next.
  See [undo looks at the database](README.md#undo-looks-at-the-database). A project that sets neither gets the same files as before.
- **New: the units can say what until now took lines written by hand.** Settings of an app hand it private files (`loadCredentials`), lock it down
  (`lockdown`, `protections`), limit its memory and its restarts (`memoryHigh`, `memoryMax`, `restartSeconds`, `restartLimitCount`, `restartLimitSeconds`),
  start it after the machine's database (`startAfter`), repeat a job at an interval (`repeatEvery`, `repeatFirstAfter`) and make up a run missed while the
  host was off (`catchUpMissed`). A value systemd would ignore or refuse is an error when you generate, and names the setting.
  See [private files, protections, limits and timers](README.md#private-files-protections-limits-and-timers).
  A project that sets none of them gets the same files as before.
- **New: `systemdFiles({ write: "units" })`** writes the units of every app, services too, for a project that puts them on the host itself.
  `workingDirectory` and `environmentFile` say where an app is that is not in a release directory of this pack's. See [only the units](README.md#only-the-units).

## [0.2.0]

- **The pack is `stable`** ([Stability labels](../../docs/features/stability-labels.md)). Spring Petclinic was deployed with it, updated and rolled back.
- **New: `rollback.sh`.** `bash rollback.sh [<version, commit or tag> | --list]` goes back to a release the host still keeps. With no name
  it starts the newest release that passed its health checks, does not run now and that no rollback has left. It builds,
  copies and migrates nothing. The app's `README.md` says how to go back when the newer release changed a table.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Going back only starts a release that was checked.** A release first deployed while `control.sh pause` holds a process with a check is not
  kept as good, and `deploy.sh` says so: deploy it once more after `resume`. A release that was good before the pause stays good.
  A release copied to the host again is not good until it has started: one whose backup or migration fails is never gone back to,
  and one deployed again during a pause with another image was never checked.
  When the release that a failed one replaced was never checked, `deploy.sh` goes back to the newest good one.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **A try to go back that stops before it starts anything changes nothing.** `rollback.sh` and `deploy.sh`'s own way back first
  look for the variables in `app.env`, the release's image (fetched only when the host does not have it), the held units and the
  release and units folders. When one is missing, no unit, mark or link changes, and the next try picks the right release.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Every command block in the READMEs pastes whole into bash and zsh**: what stood behind a command stands above the block.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **The first deployment says to make the app's directory.** The README has the command to run before `app.env` is written, and
  `deploy.sh` names it when the file is missing.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **A failed health check no longer fills the output** with the same log line many times.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**
- **Requires `pack-delivery` 0.2** (`>=0.2.0 <0.3.0`). Upgrade the packs you use together.
- **New: a service can get its app's own keys when it starts.** Set `"loadKeys": true` on the app: `app.env` then holds the login of
  the key store and none of the app's keys, and a private file is handed over by systemd. See [an app that gets its own keys](../../docs/features/deployments.md#an-app-that-gets-its-own-keys).
  A project that does not set it gets the same files as before.

## [0.1.0] (preview)

The first version on npm: `npm install --save-dev @metaobjectsdev/pack-systemd`. The entries below also say what changed since the
test builds (`0.1.0-rc.N`).

- **The metadata snapshot's token is read from the environment**, from the variable `snapshotServer.key` names. `"reader": "keys-axi"`
  on its store keeps the step of the test builds.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **Requires core 1.4 (`>=1.4.0 <2.0.0`).** The range of the first test builds was `>=1.3.0 <2.0.0`.
  Upgrading: move every pack you use in the same change as core. `pack-config` `0.1.0-rc.1` does not load on core 1.4.

- **New: `app.job @timeZone` and `write: "job-units"`.** A scheduled job with an IANA `@timeZone` (such as
  `America/New_York`) writes that zone into its timer's `OnCalendar=` lines, timer comment and README so it keeps
  its local hour across daylight-saving changes; unknown or wrong-case zone names are refused
  (`ERR_SYSTEMD_SCHEDULE`). `systemdFiles({ write: "job-units" })` writes only each scheduled job's `.service`
  and `.timer` units, marking `.release/release.env` optional for projects that deploy themselves (and refusing
  `build.image` jobs with `ERR_SYSTEMD_SETTING`).

- **New: an app gets the volumes its role is granted (`grant.volume`).** `<VOLUME>_PATH` holds the directory for a
  `build.command` and the mount path for a `build.image`; `access: read` becomes `ReadOnlyPaths=` or a read-only
  mount. A unit does not start while the directory is missing, so run the volume's `provision.sh` first. New
  settings on a volume: `hostPath`, for a directory that is already there, and `mountPath`. Refused
  (`ERR_SYSTEMD_SETTING`): a writer with no `user`, two writers with different accounts, an existing volume with
  no `hostPath`, and a volume with a `product`. A volume no app uses is still made, and `unexpressed.md` says so.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **New: `runtime.process @healthCommand` and job-trigger notes.** A process with `@healthCommand` writes a `cmd`
  entry into `release/health` and `host.sh` runs it in the health step (`docker exec` for image units; for native
  units, a `systemd-run` unit with the service unit's account, directory and variables). Job triggers (`@onMessages`, `@onEvents`, `@onFiles`) are listed in
  `unexpressed.md`.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **New: `control.sh pause` and `resume`.** They hold the processes and timers marked `@pausable`, through a
  deploy, a rollback and a reboot. `resume` starts them on the current release.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **A running app shows its record.** Each release has a `.release/build-info.json` with its system, app,
  repository, commit, version, commit time and model hash, and the app's README has the one command that shows it.
  The record names the deployment too, and `control.sh status` prints it with when the release was deployed.
  An image may be named by `digest`. For production `deploy.sh` refuses an image built from uncommitted changes, and
  with `requireReleaseTag` a commit no tag names. `RELEASE_VERSION` no longer starts with a tag's `v`, and an
  image's is its version label when it has one.
  **Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.**

- **New: `control.sh`.** `start`, `stop`, `restart`, `status` and `logs` for an app that `deploy.sh`
  deployed, or for one of its processes. A stopped app, its scheduled jobs included, stays stopped after a
  reboot, until `start` or the next deploy. It needs no MetaObjects and no Node on the host. Each release
  gains `.release/processes`, so an app deployed before this needs one deploy before `control.sh` can act on it.
- **Refused: a name that a unit or a script cannot carry** (`ERR_SYSTEMD_NAME`), such as a process called `$(reboot)`.
- **`@drainSeconds: 0` ends a process at once.** It was written as `TimeoutStopSec=0`, which systemd reads as no limit.

- **`deploy.sh` can send the metadata snapshot.** When the settings have a `snapshotServer`, the last step
  sends the [metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
  to it once the deployment has succeeded. Whatever goes wrong there is a warning, and the script still
  succeeds. It sends only when the checkout is the deployed commit and has no changes. Without the setting no file changes.

- **Resources on the host (plan row HS3).** A resource kept on a systemd target gets a directory of its
  own beside the apps, with a `provision.sh` that creates what is missing and changes nothing when run
  again. A `resource.rdb` with product `postgres` is a database added to the PostgreSQL cluster already
  on the host, which may serve other apps. Its roles, schemas and grants are the delivery pack's
  provisioning script, copied byte for byte. Each login's password is read from the `app.env` of the app
  that runs as it, and the cluster's other databases are never touched. An app reaches the database on
  `127.0.0.1` at the cluster's port, and a deployment dumps the database (`pg_dump`) before it migrates.
  A `resource.rdb` with product `sqlite`, and a `resource.volume`, get a `data/` directory and a backup
  timer. New resource settings: `port`, `admin`, `backup`, `keepBackups` and `user`. Any other product is
  still listed in `unexpressed.md`. A resource's directory or backup unit that would take an app's name
  is refused (`ERR_SYSTEMD_UNIT_CLASH`). The live tests start a PostgreSQL 18 cluster on a tmpfs in the
  host container, beside another app's database, provision twice and check that the second run changes
  nothing. No vocabulary changes.

- **A declared credential's store (ADR-0070 Amendment 3).** The README's "Kept in" names a declared
  credential's own store (`credentials.<pkg::System.credential>.store`) when the settings give one.
- **First version: an app as a systemd service (plan row HS1).** `systemdFiles()` writes, for every
  target whose platform's `emitter` is `systemd`, each app's unit files and a `deploy.sh` that builds
  a commit, copies it to a release directory of its own, migrates, swaps the `current` symlink,
  checks the health path and rolls back when the check fails. A target states its host, `system` or
  `user` scope and install root, and none is guessed (`ERR_SYSTEMD_SETTING`). An `app.job` schedule
  becomes a timer that elapses exactly when the cron expression does, or is refused
  (`ERR_SYSTEMD_SCHEDULE`). Each release records its project, version, git commit and repository, in
  a file and in the process's environment. `unexpressed.md` lists what a host still needs by hand.
  The `estate` lane of `scripts/ci-local.sh` deploys, swaps and rolls back in a throwaway container, where
  a deployed app also writes and reads a database as its own role (plan row T2).
- **An app's own variables (plan row W1).** `environments.<Env>.variables.<app>` in the settings joins the
  names contract's variables: a plain value is written in the unit, and `{ "key": "..." }` is listed for
  `app.env` with its store, which an environment may name for itself
  (`environments.<Env>.secrets.adopted`). The schedule reader moved to the delivery pack. Nothing changes for
  settings that have neither.
