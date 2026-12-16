# systemd pack

An app as a systemd service on a Linux host (plan row HS1): a server, or the workstation itself.
For every target whose platform's `emitter` setting is `systemd`, the pack writes each app's unit
files and a `deploy.sh` that builds a commit, copies it to a release directory of its own, migrates,
swaps a symlink, checks health and rolls back when the check fails. Preview, TypeScript only
(ADR-0069). It registers no vocabulary of its own.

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
| app `user` | The account a system unit runs as. None: `DynamicUser=`, an unprivileged account systemd makes. Not used for a `build.image`: its units only run the docker client, and the image sets the account |
| app `keepReleases` | How many releases the host keeps: 5 unless set, 2 at least |
| app `tag` | The image's tag, for a `build.image` |

`host`, `scope` and `installRoot` have no default: a target without one is refused
(`ERR_SYSTEMD_SETTING`).

## One source for each fact

| Fact | From |
|---|---|
| What runs on each target | the delivery pack's placement (`estateTargets`) |
| Every variable and key name | the names contract (`namesContract`), and the settings' `variables` for the app's own |
| The build, start command, port, health path, time limits and restart rule | the model's `build.command` or `build.image`, and `runtime.process` |
| The schedule | `app.job @schedule` |
| The store each key is read from | the settings' secret stores, and a declared credential's own (`credentials`) |
| Version, commit and repository of a release | git; for an image, its tag and its `org.opencontainers.image.revision` and `.source` labels |

## What is written

```
deploy/<platform>/
├── unexpressed.md                               what the files do not carry, with the manual step
└── <environment>/<system>/<target>/<app>/
    ├── deploy.sh                                run it where the repository is: bash deploy.sh [<commit>]
    ├── host.sh                                  its half on the host, sent over ssh
    ├── README.md                                the steps, every variable with its store, the checks
    └── release/                                 goes into each release as .release/
        ├── health                               what each service has to answer, and by when
        ├── migrate.names                        for a build.image that migrates: the variables Docker passes on
        └── units/                               <system>-<environment>-<app>.service, .timer, -migrate@.service
```

On the host:

```
<install root>/<system>-<environment>-<app>/
├── app.env                                      the variables, mode 600; whoever operates the host writes it
├── migrate.env                                  what only the migration reads; a build.image that migrates needs it, even empty
├── current -> releases/<commit>
├── previous -> releases/<commit>                the release the running one replaced
└── releases/<commit>/                           the built files, and .release/release.env
```

systemd reads `app.env` and, for a `build.command`, `migrate.env`; for a `build.image` Docker reads
`migrate.env`, so there each `NAME=value` line is taken literally, with no quotes.

- **A failed release does not break the running one.** A release is built from `git archive` in an
  empty directory and copied to a directory nothing runs from. A failed build, copy or migration
  stops there. A failure after the swap brings back the previous release's directory and units, checks
  them, and exits with an error.
- **The port is closed for a moment.** One unit runs one process, so the old one stops before the new
  one starts. `@drainSeconds` becomes `TimeoutStopSec=`, and the overlap it asks for is unexpressed.
- **A rollback swaps code only.** The schema stays as the migration left it; `deploy.sh` and the
  generated README say so. Write migrations the previous release can run on.
- **Every release says what it is.** `release.env` holds the project, app, environment, version, git
  commit and repository, and each process has them in its environment. An image with no revision
  label is refused.
- **Schedules are exact or refused.** A five-field cron expression in UTC becomes `OnCalendar=`
  values that elapse at the same minutes; when both day fields are restricted cron runs on either, so
  there are two. What has no one meaning in cron (`5/15`, `22-2`, `0 0 */2 * 1`) is refused
  (`ERR_SYSTEMD_SCHEDULE`).
- **Two apps never share a unit on a host** (`ERR_SYSTEMD_UNIT_CLASH`).

## Not yet

Listed in `unexpressed.md` with the manual step: writing `app.env` from the key store, a public
address and certificate, databases and other resources on the host, `build.dockerfile` and
`build.static`, `app.client`, a second replica.

## Tests

`bun test` in `typescript/` holds the golden tree to the generator, checks the schedules against
systemd's own calendar, and runs `systemd-analyze verify` and shellcheck on every generated file.
`scripts/ci-local.sh --only estate` also deploys the golden apps for real, to a throwaway container
whose PID 1 is systemd: a first release, a swap, a rollback, pruning, a timer, user units, and one app
that writes and reads a PostgreSQL container as its own role, with a password only `app.env` holds. The
container gets no privilege and no mount from the machine; it needs Docker's
`writable-cgroups` option (Docker 28 or later). Two things are not run there: `DynamicUser=`, which
needs a privilege the container is not given, and a real image, for which a script stands in for Docker.
The generated `--env-file` arguments of an image's migration are tried on the machine's own Docker.
