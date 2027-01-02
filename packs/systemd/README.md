# systemd pack

An app as a systemd service on a Linux host (plan row HS1): a server, or the workstation itself.
For every target whose platform's `emitter` setting is `systemd`, the pack writes each app's unit
files and a `deploy.sh` that builds a commit, copies it to a release directory of its own, migrates (an app with a `migrate` setting only),
swaps a symlink, checks health and rolls back when the check fails. The resources kept on such a
target get a directory of their own with a `provision.sh` (plan row HS3): a database in the PostgreSQL
cluster already running on the host, a SQLite file, or a volume. TypeScript only
(ADR-0069). It registers no vocabulary of its own.

**Install.** `npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/pack-config @metaobjectsdev/pack-delivery @metaobjectsdev/pack-systemd`. Generating needs
Node.js, whatever language your app is written in; what it writes does not. Start with
[Generate a deployment](../../docs/features/deployments.md), a complete example.

```ts
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { provider as systemdProvider, systemdFiles } from "@metaobjectsdev/pack-systemd";

export default defineConfig({ providers: [deliveryProvider, systemdProvider], generators: [systemdFiles()] });
```

```jsonc
// .metaobjects/settings.json
{
  "targets": {
    "beacon-01":   { "platform": "host", "host": "deploy@beacon-01.example", "scope": "system", "installRoot": "/opt/apps", "country": "NL" },
    "workstation": { "platform": "host", "host": "local",                    "scope": "user",   "installRoot": "~/apps",    "country": "NL" }
  },
  "platforms": { "host": { "emitter": "systemd" } },
  "environments": { "Production": { "apps": {
    "lighthouse::Beacon.api": { "migrate": "python3 dist/migrate.py", "user": "beacon", "keepReleases": 3 }
  } } }
}
```

| Setting | Means |
|---|---|
| target `host` | What `ssh` connects to, or `local` for the machine `deploy.sh` runs on |
| target `scope` | `system`: root installs the units. `user`: one account's own units, no root |
| target `installRoot` | The directory each app's releases are kept under; `~/` is allowed with `user` |
| app `migrate` | The command that migrates the schema, run in the new release before the swap. None: nothing is migrated, and an app that uses a database is listed as unexpressed |
| app `beforeMigrate`, `afterMigrate` | Scripts of your repository that run before and after that command: [scripts around the database change](#scripts-around-the-database-change) |
| app `appliedMigrations`, `knownMigrations` | Commands that list the database's changes, so that going back stops when the database has moved on; a failed start then leaves the app down, and the last line `deploy.sh` prints says so and names the command to run next: [undo looks at the database](#undo-looks-at-the-database) |
| app `user` | The account a system unit runs as. None: `DynamicUser=`, an unprivileged account systemd makes. Not used for a `build.image`: its units only run the docker client, and the image sets the account |
| app `keepReleases` | How many releases the host keeps: 5 unless set, 2 at least |
| app `tag`, `digest` | The image's tag, or its exact digest (`sha256:…`), for a `build.image`. The digest wins |
| app `requireReleaseTag`, `requireImageDigest` | Stricter rules for production: [what production refuses](../delivery/README.md#what-production-refuses) |
| app `consumerGroup` | Overrides the derived `<system>.<app>` consumer group name |
| app `loadCredentials`, `lockdown`, `protections`, `memoryMax` and ten more | What else its units say: [private files, protections, limits and timers](#private-files-protections-limits-and-timers) |

`host`, `scope` and `installRoot` have no default: a target without one is refused
(`ERR_SYSTEMD_SETTING`). `systemdFiles()` declares the settings keys this pack reads
(`SYSTEMD_SETTINGS_KEYS`) so `meta verify` reports any unread key.

A resource's block (`resourceDefaults.<platform>.<kind>`, `resources.<pkg::System.resource>`,
`environments.<Env>.resources.<pkg::System.resource>`, or a provision's block under `environments`)
chooses what is set up for it:

| Setting | Means |
|---|---|
| `product` | For a `resource.rdb`: `postgres`, a database in the PostgreSQL cluster already on the host, or `sqlite`, a file. Any other product is listed as unexpressed, to set up by hand. A `resource.volume` is a directory and takes none: one that states a product is refused |
| `name` | Physical database or SQLite file name in this environment, overriding the default from `names.json` |
| `provision` | `"create"` (default) or `"existing"`. When `"existing"`, this pack creates no directory, `provision.sh`, `backup.sh` or backup timer and skips pre-migration backups, while still wiring the app's physical name and `app.env` connection variables |
| `hostPath` | For a volume with `"provision": "existing"`: the absolute path of the directory that is already there. Needed once an app uses the volume |
| `mountPath` | For a volume an image uses: its path in the container, `/mnt/<volume>` unless set. A command runs on the host's own files, so there it has no effect |
| `version` | For `postgres`: below 16 the database is unexpressed, since its provisioning script grants `WITH INHERIT, SET` |
| `port` | For `postgres`: the port the cluster listens on, 5432 unless set. A host may run several clusters |
| `admin` | For `postgres`: the account psql runs as, and the role it connects as, over the local socket; `postgres` unless set |
| `backupSchedule` | For a file or a volume: when its timer backs it up, a five-field cron expression in UTC; `0 3 * * *` unless set (replaces `backup`) |
| `backupDays` | How many days backups are kept: 7 unless set, `0` turns backups off (replaces `keepBackups`) |
| `user` | For a file or a volume on system units: the account that owns its `data/` directory. For a volume an app writes, that app's own account unless set |

A resource is kept on a target when an app deployed there uses it (a `grant.*`), or when a
`provision.resource` places it there.

## One source for each fact

| Fact | From |
|---|---|
| What runs on each target | the delivery pack's placement (`estateTargets`) |
| Every variable and key name | the names contract (`namesContract`), and the settings' `variables` for the app's own |
| The build, start command, port, health path or command, time limits and restart rule | the model's `build.command` or `build.image`, and `runtime.process` |
| The schedule | `app.job @schedule` and `@timeZone` (UTC when absent; a job's `@onMessages`, `@onEvents` and `@onFiles` triggers are listed in `unexpressed.md`) |
| The store each key is read from | the settings' secret stores, and a declared credential's own (`credentials`) |
| A database's roles, schemas and grants | the delivery pack's provisioning script (`provisioningSql`), copied byte for byte |
| Version, commit, commit time and repository of a release | git, read by `deploy/stamp.sh`; for an image, its `org.opencontainers.image.version` (else its tag), `.revision`, `.created` and `.source` labels |

## What is written

```
deploy/<platform>/
├── unexpressed.md                               what the files do not carry, with the manual step
└── <environment>/<system>/<target>/<app>/
    ├── deploy.sh                                run it where the repository is: bash deploy.sh [<commit>]
    ├── control.sh                               starts, stops, restarts and shows what deploy.sh deployed
    ├── rollback.sh                              goes back to an earlier release the host still keeps
    ├── host.sh                                  their half on the host, sent over ssh
    ├── README.md                                the steps, every variable with its store, the checks
    └── release/                                 goes into each release as .release/
        ├── health                               what each service has to answer or pass (a page or a command), and by when
        ├── processes                            each process with its unit and stop time, for control.sh
        ├── pausable                             the units control.sh pause holds, where a process is marked
        ├── migrate.names                        for a build.image that migrates: the variables Docker passes on
        ├── migrate.steps                        the app's own scripts around the migration, where the settings name some
        └── units/                               <system>-<environment>-<app>.service, .timer, -migrate@.service, and one for each script
└── <environment>/<system>/<target>/<resource>/
    ├── provision.sh                             run it where the repository is: bash provision.sh; running it again changes nothing
    ├── host.sh                                  its half on the host, sent over ssh
    ├── backup.sh                                installed on the host; makes one backup
    ├── README.md                                the steps, each login and where its password comes from, how to restore
    ├── <database>.sql                           for postgres: the delivery pack's provisioning script
    └── units/                                   for a file or a volume: <system>-<environment>-<resource>-backup.service and .timer
deploy/stamp.sh, deploy/stamp.model              say which release it is, for every platform's scripts
```

On the host:

```
<install root>/<system>-<environment>-<app>/
├── app.env                                      the variables, mode 600; whoever operates the host writes it
├── migrate.env                                  what only the migration reads; a build.image that migrates needs it, even empty
├── current -> releases/<commit>
├── previous -> releases/<commit>                the release the running one replaced
└── releases/<commit>/                           the built files, .release/release.env and .release/build-info.json
<install root>/<system>-<environment>-<resource>/
├── backup.sh
├── backups/                                     mode 700: backups kept for backupDays days
└── data/                                        a SQLite file (<database>.sqlite3) or a volume's files
```

systemd reads `app.env` and, for a `build.command`, `migrate.env`; for a `build.image` Docker reads
`migrate.env`, so there each `NAME=value` line is taken literally, with no quotes.

- **A failed release does not break the running one.** A release is built from `git archive` in an
  empty directory and copied to a directory nothing runs from. A failed build, copy or migration
  stops there. A failure after the swap brings back the previous release's directory and units, checks
  them, and exits with an error.
- **The port is closed for a moment.** One unit runs one process, so the old one stops before the new
  one starts. `@drainSeconds` becomes `TimeoutStopSec=`: how long the process has to finish its work at
  any stop, whether by hand, at a restart or at a deployment.
- **A rollback swaps code only.** The schema stays as the migration left it; `deploy.sh` and the
  generated README say so. Write migrations the previous release can run on ([Go back a version](#go-back-a-version)).
  With two settings, going back [stops when the database has moved on](#undo-looks-at-the-database).
- **Every release says what it is.** `release.env` holds the project, app, environment, version, git
  commit and repository, and each process has them in its environment. It also holds the deployment and when
  `deploy.sh` last deployed this release, which `control.sh status` prints. An image with no revision
  label is refused. `build-info.json` beside it is [the record](../delivery/README.md#the-record-of-what-is-deployed):
  the system, app, deployment and owner, the repository, commit, version, commit time (`created`) and model hash. Each app's README has the
  command that shows it for the running release, which copies nothing to the host:
  `ssh <host> sh -s -- show file <install root>/<app>/current/.release < deploy/stamp.sh`.
- **A production release has no uncommitted changes.** `deploy.sh` builds a commit, never the working tree, and
  refuses an image whose version ends in `-dirty`. With `requireReleaseTag` it refuses a commit no tag names.
- **Schedules are exact or refused.** A five-field cron expression in the job's `@timeZone` (UTC
  when none is set) becomes `OnCalendar=` values that elapse at the same minutes; when both day
  fields are restricted cron runs on either, so there are two. What has no one meaning in cron
  (`5/15`, `22-2`, `0 0 */2 * 1`), or a `@timeZone` that is not a known IANA zone in exact case,
  is refused (`ERR_SYSTEMD_SCHEDULE`). A wrong-case name outside the runtime's `Intl` list (such
  as an alias like `Etc/UTC` or a newer spelling like `Europe/Kyiv`) is caught only on a machine
  with a `/usr/share/zoneinfo` zone database. At a daylight-saving clock change (checked with
  `systemd-analyze calendar`): when clocks spring forward across a scheduled local time (for
  example `02:30` in `America/New_York` on the spring transition night), systemd skips that day's
  run and next elapses on the following day; when clocks fall back so a local time occurs twice
  (for example `01:30` in `America/New_York` on the autumn transition night), systemd runs the
  job once at the first occurrence (before the offset changes) and does not repeat it at the
  second. Backup schedules (`backupSchedule`) remain in UTC.
- **A name can never be a command.** Units and scripts carry the names of the model, so a system,
  environment, app, resource or process whose name holds anything but letters, digits, `.`, `_` and `-` is refused
  (`ERR_SYSTEMD_NAME`).
- **Two apps never share a unit on a host** (`ERR_SYSTEMD_UNIT_CLASH`), and no resource's directory
  or backup unit shares an app's name.

When the settings name a `snapshotServer`, `deploy.sh` ends by sending the
[metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
to it. A failure there is a warning and never a failed deployment. It sends only when the
checkout is the deployed commit and has no changes, because the model is read from the checkout; a
rollback to an older commit therefore warns and sends nothing.

## An app that loads its own keys

With `"loadKeys": true` on an app, every process, job and migration of it starts through `load-keys.sh`, which each
release carries, and then becomes the app's own command
([how it works](../../docs/features/deployments.md#an-app-that-gets-its-own-keys)). What changes on the host:

- **`app.env` holds the login of the store**, not the keys. The app's `README.md` lists what goes in it.
- **A private file is handed over by systemd** (`LoadCredential=`), so root owns it and the app's own account need not
  be able to read it. The app's process can read the copy systemd makes for it.
- **An image needs nothing for it**: the script runs on the host, around the Docker client.
- **The host needs `curl`** for Infisical.
- **A store that is not up yet is asked again** every 5 seconds, for as long as it takes. A process with no health check
  has to stay up for 15 seconds instead of 5 for a deployment to pass.

## Private files, protections, limits and timers

A unit written by hand often says more than how to start the app: what the process may not touch, how much
memory it gets, which private file it is handed. These settings of an app write the same lines, so nothing has to be
added beside the generated files. Each is off until you set it, and an app that sets none gets the files it had.

```jsonc
// .metaobjects/settings.json, under environments.Production.apps
"lighthouse::Beacon.api": {
  "user": "beacon",
  "loadCredentials": "store.json:/etc/beacon/store.json",
  "lockdown": true,
  "protections": "StateDirectory=beacon; MemoryDenyWriteExecute=yes",
  "memoryHigh": "400M",
  "memoryMax": "512M",
  "startAfter": "postgresql.service",
  "restartSeconds": 5,
  "restartLimitCount": 5,
  "restartLimitSeconds": 300
},
"lighthouse::Beacon.tidy": { "user": "beacon", "catchUpMissed": true }
```

| Setting | Means | In the unit |
|---|---|---|
| `loadCredentials` | Private files systemd hands to the app, each `<name>:<file on the host>`, with spaces between. Root owns the file, and the app reads a copy at `$CREDENTIALS_DIRECTORY/<name>`. `deploy.sh` stops when a file is missing or others can read it | `LoadCredential=` |
| `lockdown` | `true`: the process may not write to the system, see home directories, other processes or devices, gain rights, or make unusual system calls. It may still use the network | 21 lines, listed below |
| `protections` | Single protections, `<Directive>=<value>` with `;` between. One that `lockdown` writes too replaces that line | as given |
| `memoryHigh`, `memoryMax` | Above the first the app is slowed down, above the second it is ended: `"512M"`, or a share of the host's memory such as `"25%"` | `MemoryHigh=`, `MemoryMax=` |
| `startAfter` | Units of the same machine that start first at a boot, such as the database's. The order alone: the app also runs without them | `After=` |
| `restartSeconds` | How long systemd waits before it starts an ended process again: 2 unless set, 5 with `loadKeys` | `RestartSec=` |
| `restartLimitCount`, `restartLimitSeconds` | So many starts in so many seconds, and systemd leaves the process stopped. Set both | `StartLimitBurst=`, `StartLimitIntervalSec=` |
| `repeatEvery` | For a job with no `@schedule`: it starts again so long after its last start, such as `"15min"` (`s`, `min`, `h` or `d`) | `OnUnitActiveSec=` |
| `repeatFirstAfter` | The first run, so long after a boot; `repeatEvery` unless set | `OnActiveSec=` |
| `catchUpMissed` | `true`, for a job with a `@schedule`: a run missed while the host was off is made up when it is on again, once | `Persistent=true` |
| `workingDirectory`, `environmentFile` | Where the app is, and its file of variables, when your project puts it there itself. Only with [units alone](#only-the-units) | `WorkingDirectory=`, `EnvironmentFile=` |

**A job's or service's own login to the key store** can be one of the private files. Name it as the login's variable, as in
`"loadCredentials": "KEYS_VAULT_CLIENT_SECRET:/etc/beacon/login"` beside `"loadKeys": true`. The start script signs in with it,
`app.env` need not hold it, and the app never sees it.

**What `lockdown` writes**: `NoNewPrivileges=yes`, an empty `CapabilityBoundingSet=`, `ProtectSystem=strict`, `ProtectHome=yes`,
`PrivateTmp=yes`, `PrivateDevices=yes`, `ProtectProc=invisible`, `ProtectHostname=`, `ProtectClock=`, `ProtectKernelTunables=`, `ProtectKernelModules=`,
`ProtectKernelLogs=` and `ProtectControlGroups=yes`, `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`, `RestrictNamespaces=`,
`RestrictRealtime=`, `RestrictSUIDSGID=` and `LockPersonality=yes`, `SystemCallArchitectures=native`, `SystemCallFilter=@system-service` and
`SystemCallErrorNumber=EPERM`.

- The volumes the model lets the app write stay writable. For anything else it writes, add `StateDirectory=<name>` (`/var/lib/<name>`) or
  `ReadWritePaths=<directory>` to `protections`.
- `MemoryDenyWriteExecute=yes` is not in it, since Node.js and Java do not start with it. Add it for an app that can take it.
- To loosen one line, give it in `protections`: `"ProtectHome=read-only"`.

**What systemd would ignore or refuse is an error when you generate**, and names the setting: a directive this pack does not know, a
value systemd does not take, a limit that could never be reached, a made-up run for a job with no schedule. Most
protections do not work in a user's own units (`"scope": "user"`), nor does an order after the machine's units, so there they
are errors too. Memory limits in a user's units need a host with cgroup v2 alone, as current distributions have. A `build.image` takes none of the
protections, memory limits and private files: its unit only runs the docker client, and they would not reach the app.

The units need systemd 247 or newer. On the host, `systemd-analyze security <unit>` rates what a unit leaves open.

## Scripts around the database change

Some apps need a step of their own around a migration: close the shop, drain a queue, fill a new column. Put each step in a
script in your repository and name the scripts in the app's settings, in the order they run, with spaces between:

```jsonc
// .metaobjects/settings.json, under environments.Production.apps
"lighthouse::Beacon.api": {
  "user": "beacon",
  "beforeMigrate": "ops/close.sh ops/drain.sh",
  "migrate": "python3 dist/migrate.py",
  "afterMigrate": "ops/open.sh",
  "appliedMigrations": "python3 dist/migrate.py applied",
  "knownMigrations": "ls migrations"
}
```

`deploy.sh` then runs them in the new release, one after the other. This is from a run of it:

```
buoy-production-light: running app/ops/close.sh, before the migration
buoy-production-light: running app/ops/drain.sh, before the migration
buoy-production-light: migrating. A rollback swaps code only: the database schema stays as the migration left it.
buoy-production-light: running app/ops/open.sh, after the migration
buoy-production-light: starting release 1761105b91dd59a7c58702a3a0ed3ca42a789f9a
buoy-production-light: release 1761105b91dd59a7c58702a3a0ed3ca42a789f9a is running
```

- **A script runs as the app does**: the same variables, keys, private files, protections and account. `migrate.env`, which only the migration reads,
  is not given to it.
- **It is a file that may be run**, with a `#!` line: `git add --chmod=+x ops/close.sh`. `deploy.sh` stops before anything when one is missing or
  may not be run. For a `build.image` it is a file of the image, found from its working directory, and cannot be checked first.
- **A setting names scripts, not commands.** What a script needs to know goes into the script.
- **Every deployment runs all of them**, also one that changes nothing in the database. So each has to be safe to run again. Going back runs none.
- **They need `deploy.sh`.** With [only the units](#only-the-units), nothing runs them.

The first script that fails stops the deployment, and the running release is not touched:

| What failed | The database | What to do |
|---|---|---|
| A script before | As it was, but for what the scripts did themselves | Mend it and deploy again |
| The migration | As the failed migration left it | Mend it and deploy again |
| A script after | **Changed.** The release that runs now runs on it | Mend it and deploy again, which runs every step again |

The message says which script it was and which of these holds. This is one that failed after the migration:

```
buoy-production-light: app/ops/open.sh FAILED, so the deployment stopped. THE DATABASE HAS BEEN CHANGED: the migration ran, and it stays. The running release (1761105b91dd59a7c58702a3a0ed3ca42a789f9a) was not touched, and it now runs on the changed database. Mend the script and deploy again: that runs every step again. What the script wrote is on the host: journalctl -u buoy-production-light-after-migrate-1@1151afe964bc36f735fdb0c723f39d765b95f2d9.service
```

What a script wrote is never printed by `deploy.sh`, since the script has the app's keys. It is in the host's journal.

## Undo looks at the database

Going back swaps the code and leaves the database. With `appliedMigrations` and `knownMigrations` set (both, or neither), it first looks whether the older
release knows every change the database has. Each is a command that prints the names of database changes, one a line:

| Setting | Prints | Runs |
|---|---|---|
| `appliedMigrations` | The changes the database has, from the table your migration tool keeps | In the newest release, as the migration does, when you go back |
| `knownMigrations` | The changes this release brings, such as the names of its files | In each new release, before its migration; the release keeps the list |

Both have to spell a name the same way. `meta migrate` keeps its names in the table `_metaobjects_migrations`, and each is the name of a directory. After each
migration `deploy.sh` compares the two, and prints a note when they do not fit.

**When the database has moved on, nothing changes**, `rollback.sh` exits 1, and it says what is in the way:

```
buoy-production-light: NOT GOING BACK: the database has moved on. Release 1.0.0-6-gb3cabc8 (commit b3cabc894bc0) does not know these changes:
  004_rope.sql
What can be done instead:
  - Deploy a newer release with the fault mended: bash deploy.sh <commit>
  - Or stop the app, put back the backup from before these changes, and go back again. What was written since is lost.
    README.md has the steps: Go back a version.
  - Or, when you know that the older release runs on the database as it is: bash deploy.sh b3cabc894bc0
    That is a new deployment, with its migration, and it does not ask this again.
buoy-production-light: nothing was changed: release 1.0.0-8-ga207fd5 (commit a207fd5e2f49) is still the current one.
```

- **With no database change in between**, going back works as before.
- **`deploy.sh` keeps to it too.** When a new release is not healthy and its migration changed the database, `deploy.sh` does not go back. The failed release
  stays installed and **the app stays down**. The last line `deploy.sh` prints says so and names the command to run next: `bash deploy.sh`,
  once you have mended the fault and committed. Leave the two settings out if an older release on a newer database is better for your app than that.
- **When it cannot be told, nothing goes back**: the database does not answer, a command fails or takes over two minutes, or a release has no list.
- **The release that ran before you set this** gets a list at the next deployment: what the database had just before that migration.

## Only the units

For a project that puts its apps on the host itself and wants systemd's files alone, pass `write: "units"`, or
`write: "job-units"` for the jobs a timer starts and nothing else:

```ts
export default defineConfig({ providers: [deliveryProvider, systemdProvider], generators: [systemdFiles({ write: "units" })] });
```

An app in a directory of its own, with its own settings file, says so:

```jsonc
"lighthouse::Beacon.tidy": {
  "user": "beacon",
  "workingDirectory": "/srv/tidy",
  "environmentFile": "/etc/beacon/tidy.env",
  "loadKeys": true,
  "loadCredentials": "KEYS_VAULT_CLIENT_SECRET:/etc/beacon/login",
  "catchUpMissed": true
}
```

The unit then runs in `/srv/tidy` and does not start without `/etc/beacon/tidy.env`. Put `load-keys.sh` at
`/srv/tidy/.release/load-keys.sh`.

This writes only `<app>.service`, and `<app>.timer` where a timer starts the app, under each app's `release/units/`
directory and omits `deploy.sh`, `control.sh`, `host.sh`, `README.md`, resources, `stamp.sh` and
`unexpressed.md`. Each service unit expects the deployed code at `<install root>/<app>/current`, unless `workingDirectory` says where it is,
and reads its environment from `<install root>/<app>/app.env` (required when the model gives the
job variables from `app.env`, optional otherwise); `.release/release.env` is marked optional
(`EnvironmentFile=-…`) so the unit starts without a `deploy.sh`-written release record. An
app with `build.image` is refused (`ERR_SYSTEMD_SETTING`) in this mode because an image
unit reads `RELEASE_IMAGE` from that release file. An app with `"loadKeys": true` also gets its `load-keys.sh`
under `release/`, for your own deployment to put in the release's `.release/` directory.

## Start, stop and look

`control.sh` runs an app that `deploy.sh` deployed. It reaches the host as `deploy.sh` does, needs only
bash and `ssh` where you run it, and needs neither MetaObjects nor Node on the host.

- `status` shows each process, its health and the release.
- `stop`, `start` and `restart` act on every process when none is named.
- `pause` holds what the model marks `@pausable`; `resume` ends it.

```bash
bash control.sh status
bash control.sh stop [<process>]
bash control.sh logs [<process>] [--follow]
bash control.sh pause
```

| Exit | Means |
|---|---|
| 0 | It runs and is healthy, or the word worked |
| 1 | It does not, or the word failed |
| 2 | Wrong use, or this host cannot do it |

The words, answers and exit codes are the [compose pack's](../compose/README.md#start-stop-and-look).

- **`stop`** tells every process at the same moment, gives each its `@drainSeconds` (systemd's own 90
  seconds without one), says how long it took and whether the work was finished, and ends it after that.
  It also disables the units, so a stopped app stays stopped after a reboot, until `start` or the next deploy.
- **`start`** and **`restart`** wait for the health check `deploy.sh` uses, and exit 1 when it does not pass.
  They run the current release, with an image by the digest `deploy.sh` found.
- **`pause`** stops the processes marked [`@pausable`](../delivery/README.md) and the timers of marked jobs, and
  nothing else. A deploy, a rollback and a reboot keep the pause, until `resume` starts them on the current
  release. The pause is a file, `paused`, in the app's directory on the host. A job's run in hand is left to
  finish, a run missed is not made up (unless `catchUpMissed` is set), and a queue is left alone. `start` and `restart` leave what is held alone.
  It exits 1 when a part did not stop and 2 when nothing is marked. A rollback to a release from before the
  mark, or to scripts from before this word, starts the part again.
- **A scheduled job** (`app.job` with a `@schedule`): `stop` stops its timer and a run in hand, and no run
  starts until `start` or the next deploy. `restart` restarts the timer and leaves a run in hand alone.
  A job with no schedule can be stopped, not started: `start` exits 2 and names the unit to run.
- **`status` and `logs`** only read. No word touches a database.

`logs --follow` ends with Ctrl-C. Over ssh the host's half ends when it next writes a line.

## Go back a version

When an update fails after the swap, `deploy.sh` goes back by itself (above). To go back by hand:

- With no name, it starts the newest good release that does not run; again goes further back.
- `--list` shows the releases kept on the host, and which one runs.
- `<version>` is also a commit or a tag.

```bash
bash rollback.sh
bash rollback.sh --list
bash rollback.sh <version>
```

With no name it starts the newest release that passed its health checks, does not run now and was not left by an earlier
rollback. A release that a later start failed with is not chosen either. When there is none, it says so and changes
nothing. Any release that passed can be named. A try that stops before it starts anything, as with a variable `app.env`
does not set or an image that is neither on the host nor fetched, leaves every release as it was.

A release copied to the host again is not good until it has started and passed its checks, so one whose backup or
migration fails is never chosen.

**A release deployed during a pause is not kept as good** when the pause holds a process that `deploy.sh` checks: nothing
checked it. No rollback starts it by itself. `control.sh resume` does not change that, so run `deploy.sh` once more after
it. A release that was good before stays good through a rollback or a deploy during the pause, unless the deploy gives
it another image. A held timer does not matter here: nothing checks one.

When a new release fails and the one it replaced was never checked, `deploy.sh` goes back to the newest good one instead.

It swaps to a release the host still keeps (`keepReleases`), so it builds, copies and migrates nothing, and waits for
the health check `deploy.sh` uses. Exit 0 means that the older release runs and is healthy, 1 that it does not or that
there is none or that [the database has moved on](#undo-looks-at-the-database), 2 wrong use. For a release the host no longer keeps, `bash deploy.sh <commit or tag>` builds and deploys
it again.

**When an update changed a table.** A rollback changes code only: the database schema stays as the migration left it. So write each migration so that the
version before it still runs: add a column or a table in one release, and rename or drop the old one only in a later
release, once you will not go back past the one that stopped using it. When the app migrates,
`deploy.sh` backs up each database (PostgreSQL or SQLite) the host keeps for it first, as `before-<commit>`. If the older release
cannot use the changed table, its health page may still answer 200 while other pages fail. Deploy a fixed newer
release, or stop the app, put that backup back and go back: the generated READMEs have the commands. That loses what was
written since the backup.

## Resources on the host

Nothing here installs a server. A `postgres` database goes into the cluster the host already runs,
which may serve other apps' databases; the shared cluster is the case it is built for.

- **`provision.sh` creates what is missing and nothing else.** It checks that the cluster answers on its
  port to its administrator over the local socket, then runs the delivery pack's provisioning script
  for the database: roles created only when missing, the database and its schemas with their owners,
  and the model's grants. The script names no other database and removes no privilege, so the
  cluster's other databases are never touched. Run again, it changes nothing: not a role, grant or
  password hash, and not a file.
- **A login's password comes from the app that runs as it.** For each login, `provision.sh` reads the
  password variable from the `app.env` of the app on the same host that runs as that role, through
  systemd, so it gets the value the unit gets. It sets the password only when the login cannot already log
  in with it over `127.0.0.1`. No password is written to a file or a command line. A login no app on the
  host runs as, such as a schema owner that only migrations use, is listed with the command to set it
  by hand.
- **An app reaches the database on `127.0.0.1`, at the cluster's port.** Those two values are written in
  its units, so `app.env` holds only the password. The cluster's `pg_hba.conf` has to accept a password
  login from there; configuring the cluster is left to whoever runs it.
- **A PostgreSQL database is dumped before each migration.** A deployment of an app that migrates it runs the
  database's `backup.sh` first, a `pg_dump -Fc` of that database alone. (A SQLite file is covered in the next item.) If the dump fails, nothing is
  migrated. The README says how to restore with `pg_restore`.
- **A SQLite file or a volume gets a directory and a backup timer.** `provision.sh` creates `data/`
  (owned by `user` on system units) and `backups/`, installs the timer and starts it. A SQLite file is
  backed up with SQLite's own `.backup`, safe while it is in use, and on system units as the account that
  owns the file, so that what SQLite leaves beside it stays the app's; a deployment of an app that
  migrates it runs the same `backup.sh` before the migration (when `backupDays` is greater than 0, and
  exiting 0 when the file does not exist yet on first deployment); a volume is backed up as a tar archive.
  A SQLite database receives only its database name (no host, port, login, password or file path), so the
  file's path is given to the app by hand, as `unexpressed.md` says.
- **An app gets the volumes its role is granted** (`grant.volume`), in each of its processes and in its
  migration, and reads the path from `<VOLUME>_PATH`. A `build.command` runs on the host's own files, so the
  variable holds the directory itself. A `build.image` has the directory mounted at `mountPath`.
- **`access: read` is enforced by Docker for an image and by systemd for a system unit** (`ReadOnlyPaths=`).
  User units all run as one account and get no such line, so there the files' own permissions decide. The
  same is true where systemd itself runs in a container that may not mount anything: it ignores the line.
- **An app does not start while a volume's directory is missing** (`AssertPathIsDirectory=`), so it never
  writes into an empty one by mistake. Run the volume's `provision.sh` before the first deployment.
- **A volume has one owner.** The app that writes it needs a `user` on system units, because the account
  `DynamicUser=` makes owns no directory. Two writers with different accounts, or a volume whose own `user`
  is not its writer's, are refused (`ERR_SYSTEMD_SETTING`). An image's process has the account the image
  sets: when that is not root, give it the directory by hand with `chown`.
- **A volume is on one host.** Apps on two targets that share one copy of it are refused by `meta verify`
  (`ERR_VOLUME_SPLIT`).

## Not yet

Listed in `unexpressed.md` with the manual step: writing `app.env` from the key store, a public
address and certificate, a resource in any other product (and installing a server for one),
`build.dockerfile` and `build.static`, `app.client`, a second replica.

**Response compression belongs on the proxy.** Neither the generated server nor the systemd units
compress HTTP responses. Enable `gzip` or `br` on the reverse proxy or tunnel you place in front
of the app's port (see [Keeping lists and responses small](../../docs/features/keeping-lists-small.md#who-compresses)).

## Tests

`bun test` in `typescript/` holds the golden tree to the generator, checks the schedules against
systemd's own calendar, and runs `systemd-analyze verify` and shellcheck on every generated file. With a stand-in for `ssh` it also runs a
`deploy.sh` that sends the metadata snapshot to a server that answers and to one that is down.
It refuses names that would run a command.
`scripts/ci-local.sh --only estate` also runs every word of `control.sh` in a container of its own, over a
reboot with the app running, one with it stopped and one with a part paused, has one app write a volume that
another reads and cannot write, over a restart and a reboot, and deploys the golden apps for real, to a throwaway container
whose PID 1 is systemd: a first release, a swap, a rollback by itself and by `rollback.sh`, pruning, a timer and user units. The container
runs a PostgreSQL 18 cluster on a tmpfs that already serves another app's database: the resources'
`provision.sh` scripts add the estate's database to it, and a SQLite file and a volume beside the
apps, each run twice. The second run changes nothing, and the other database is not touched. The app then
writes and reads its database as its own role, with a password only `app.env` holds, and every
migration is preceded by a backup. The
container gets no privilege and no mount from the machine; it needs Docker's
`writable-cgroups` option (Docker 28 or later). Three things are not run there: `DynamicUser=` and
`ReadOnlyPaths=`, which need a privilege the container is not given (the test's reader is refused by the files' owner), and a real image, for which a script stands in for Docker.
The settings of [private files, protections, limits and timers](#private-files-protections-limits-and-timers) run in a container of their own,
which may make mounts since systemd sets a sandbox up with them: a locked-down service is compared with a unit written by hand, property by
property, and a job in a directory of its own signs in to a made-up key store and makes up a missed run. The same service migrates a SQLite file, with
scripts before and after it that work and that fail, and goes back with and without a database change in between.
The generated `--env-file` arguments of an image's migration are tried on the machine's own Docker.
