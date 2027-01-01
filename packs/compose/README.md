# compose pack

Docker Compose, one site (round 2 design slice 8, part 1; plan row C1). For every target whose
platform's `emitter` setting is `compose`, the pack writes a Compose project per environment and
system that starts the system's relational databases (PostgreSQL) and key-value stores (Valkey),
declares its volumes, runs each process of its apps, and sets up each role, user and password from the grants.
TypeScript only (ADR-0069). It registers no vocabulary of its own.

**Install.** `npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/pack-config @metaobjectsdev/pack-delivery @metaobjectsdev/pack-compose`. Generating needs
Node.js, whatever language your app is written in; what it writes does not. Start with
[Generate a deployment](../../docs/features/deployments.md), a complete example.

```ts
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { provider as composeProvider, composeFiles } from "@metaobjectsdev/pack-compose";

export default defineConfig({ providers: [deliveryProvider, composeProvider], generators: [composeFiles()] });
```

```jsonc
// .metaobjects/settings.json
{
  "targets": { "dc-rotterdam": { "platform": "docker", "country": "NL" } },
  "platforms": { "docker": { "emitter": "compose" } },
  "resourceDefaults": { "docker": { "rdb": { "product": "postgres", "version": "18" },
                                     "keyValue": { "product": "valkey", "version": "9" } } }
}
```

## One source for each fact

The pack lays out what the rest of the model already decided. It names, places and grants nothing
itself:

| Fact | From |
|---|---|
| What runs on each target | the delivery pack's placement (`estateTargets`), the one the settings rules check |
| Every variable, role, database and key-store key name | the names contract (`namesContract`, `adminKey`, `roleSecretKey`) |
| Each database's roles, schemas and grants | the delivery pack's provisioning script, copied byte for byte (`provisioningSql`) |
| How each process starts, its port, health page or command, stop time and restart rule | `runtime.process`, as the delivery pack reads it (`readProcesses`) |
| Product, version, tag and replicas | the settings (`resolveResource`, `resolveApp`) |
| The store each key is read from | the settings' secret stores (`resolveGeneratedStore`, `resolveAdoptedStore`), and a declared credential's own (`resolveCredentialStore`) |
| An API's address in an environment | `environments.<name>.addresses` in the settings |

## What is written

```
deploy/<platform>/
├── unexpressed.md                               what the files do not carry, per project
└── <environment>/<system>/<target>/
    ├── compose.yaml                             project <system>-<environment>-<target>
    ├── compose.test.yaml                        for a throwaway test environment only
    ├── deploy.sh                                deploys the checkout: provision.sh, then the apps
    ├── rollback.sh                              goes back to an earlier release that was healthy
    ├── build.sh                                 builds an app's image and labels it with its commit and version
    ├── control.sh                               starts, stops, restarts and shows the apps
    ├── provision.sh                             when the project starts a database or cache
    ├── provision/<database>.sql                 the delivery pack's script for each database
    └── README.md                                how to run it, and every variable with its store
deploy/stamp.sh, deploy/stamp.model              say which release it is, for every platform's scripts
```

- **`resource.rdb` on `postgres` 15 or later**: a `postgres:<version>` service with a named data
  volume, a `pg_isready` health check over TCP (which the image's first-start setup server does not
  answer), and its administrator password read from a Compose secret
  (`<SYSTEM>_<RESOURCE>_ADMIN_PASSWORD`) through `POSTGRES_PASSWORD_FILE`. An older version is not
  started and is listed as unexpressed: `provision.sh` sets passwords with psql's `\getenv`.
- **`resource.keyValue` on `valkey`**: a `valkey/valkey:<version>` service whose users live in an
  ACL file under `/data`, so a restart keeps them. The administrator is the default user: its
  password's SHA-256 is written into the file at each start, from the secret, so the plain password
  is on no disk and no command line. `@volatile` saves nothing; otherwise the data and the ACL
  file are on a named volume with append-only persistence.
- **`resource.volume`**: a named volume (using the resource's `name` setting when set). Every service and job
  whose role has a `grant.volume` on it mounts it, read only for `access: read`, and reads its path from
  `<VOLUME>_PATH`. That is `/mnt/<volume in kebab case>`, or the volume's `mountPath` setting. A volume no app
  here is granted is still declared, so its data is not orphaned. Two things to know:
  - An image that runs as a user other than root must create the mount path, owned by that user. Docker gives a
    new volume the owner that path has in the image, and root when the image has no such directory.
  - With `replicas` above 1, every copy writes the same directory. The project's `README.md` says so.
- **An existing volume** (`provision: "existing"`) is mounted and never created or removed: an `external` Docker
  volume under its `name`, or, with `hostPath`, that directory of Docker's machine. A directory that is not
  there stops the start; Docker does not make an empty one.
- **Existing resources and physical names**: a resource with `provision: "existing"` (in `resources`, `environments.<Env>.resources` or `provisions`) is neither started, provisioned, backed up nor removed; its apps still receive its resolved physical `name` (`DB_NAME`, `DOCUMENTS_BUCKET`, …) and required host/port/password variables. A `name` override on a created Postgres database renames its provisioning SQL and `DB_NAME`. `backupSchedule` and `backupDays` are noted in `unexpressed.md`.
- **Settings keys**: `composeFiles()` declares the settings keys this pack reads (`COMPOSE_SETTINGS_KEYS`) so `meta verify` reports any unread key.
- **`app.service` and `app.job`**: the image is `build.image`'s repository with the settings'
  `digest` or `tag`, or a required `<SYSTEM>_<APP>_IMAGE` variable; the environment is the names contract's
  variables, with each host and port pointing at the project's own service, each fixed value
  written, each secret a required variable named after its key, the app's own `variables` from the settings, and every other value (an output
  of a resource this pack does not start, an API address the settings do not give) a required
  variable. A job is in the `jobs` profile: `docker compose run --rm <job>` starts it. Each app
  waits for the database and cache it uses to be healthy. `replicas` from the settings becomes
  `deploy.replicas`, for each of the app's services. `app.client` is not run.
- **`runtime.process`**: a service each, all from the app's one image: see
  [The processes of an app](#the-processes-of-an-app).

Every required value is written `${NAME:?}`, so any `docker compose` command stops and names the
first one missing; nothing secret is written into a file.

`provision.sh` starts the project's databases and caches (`docker compose up -d --wait`), runs
each database's script through `psql` over the container's local socket, sets each login's
password, and creates a Valkey user per login-capable role holding a `grant.keyValue` on a cache
(directly or through `@memberOf` groups), restricted to
its key prefixes, with `+@read` (and `+@write` for `readWrite`), then `ACL SAVE`. Beside a prefix
the role writes, one it only reads is `%R~<prefix>*`, so the write does not reach it. Every password
is read from the environment and passed into the container by name, or on valkey-cli's input,
never as an argument. Running it again changes nothing. Run it before `docker compose up -d`, and
again after any command that recreates a database or cache.

`deploy.sh` deploys the project from a git checkout: it sets the release variables below, finds the exact
image of each app, runs
`provision.sh` when there is one, then `docker compose up -d`, and waits until each service that keeps
running runs, and is healthy where it has a health check. Then it checks each process the model declares,
[as below](#when-a-process-is-healthy). A step that fails ends the script with that
step's exit status. A service you add that finishes by itself is started and not waited for. An app whose
model declares no process has no health check here, so one that starts and then keeps crashing is not
noticed. A project with nothing but jobs has nothing to start, and the script says so. Both steps still
run by hand.

When the settings name a `snapshotServer`, `deploy.sh` ends by sending the
[metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
to it. A failure there is a warning and never a failed deployment.

### The processes of an app

An app's `runtime.process` children mean here what they mean to the systemd pack. The first process is
the service named after the app, and each other one is `<app>-<process>`. An app with no process is one
service that its image starts by itself, with `restart: unless-stopped`.

| In the model | In `compose.yaml` |
|---|---|
| `@command` | `/bin/sh -c "<command>"` in the image, whose own entrypoint it replaces. Without one the image starts as it does by itself |
| `@port` | published on 127.0.0.1 of the machine Docker runs on, under the same number. Docker picks a free one where that number cannot be had: for several copies, for an ephemeral environment, in `compose.test.yaml`, and when two services on one machine want it |
| `@healthPath`, `@healthTimeoutSeconds` | nothing but a comment: `deploy.sh` asks the page, [as below](#when-a-process-is-healthy) |
| `@healthCommand` | `healthcheck:` (`test: ["CMD", ...]`) on the container; `deploy.sh` and `control.sh` wait for Docker's health status to reach `healthy` |
| `@drainSeconds` | `stop_grace_period`: how long the process has to finish its work at any stop, whether by hand, at a restart or at a deployment. Without it Docker gives 10 seconds |
| `@restart` | `restart`: `always` is `unless-stopped`, `onFailure` is `on-failure`, `never` is `no`; absent is `unless-stopped` |

**Start the command with `exec`** (`exec node dist/worker.js`). The stop signal goes to the first program of
the container, which is the shell. A shell that waits for your program may not pass the signal on, and the
program is then killed when its time is up, with its work unfinished.

A job runs its first process. Its command and stop time are written; its port, health page or command,
restart rule and any declared triggers (`@onMessages`, `@onEvents`, `@onFiles`) mean nothing to
`docker compose run` and are listed in `unexpressed.md`.

#### When a process is healthy

`deploy.sh` decides it as the systemd pack does. With a port and a health page, the page must answer 2xx
within `@healthTimeoutSeconds` (60 seconds when absent). With `@healthCommand`, Docker runs the command
inside the container and every copy must report `healthy` within `@healthTimeoutSeconds`, and has at
least 10 seconds, so Docker's first run comes in time. Without either, the process must stay up for 5 seconds,
and has at least 10 to do so. With several copies, each has to pass. When a process does not in time, the script
names the service, says what the page answered, shows the end of its log and ends with status 1:

```
beacon-production-server: service web was not healthy within 60 seconds (GET /health on port 8080: no answer)
```

Then it goes back by itself to the release that ran before, and still exits 1 ([Go back a version](#go-back-a-version)).

The page is asked from outside the container, with `curl` on the machine Docker runs on, because an image may hold
no `curl`, no `wget` and no shell to ask with. When Docker is reached over `ssh://` (`DOCKER_HOST` or the
Docker context), the script asks over ssh. It refuses a Docker on another machine reached over TCP before it
starts anything, since nothing could ask the page there. So `compose.yaml` has no `healthcheck` for an app:
`docker compose ps` shows no health for it, and nothing asks the page between deployments. A `HEALTHCHECK` the
image has of its own still runs, and `deploy.sh` does not wait for it on a process the model declares.

#### An app that loads its own keys

With `"loadKeys": true` on an app, each of its containers starts through `load-keys.sh`, which is written into
`compose.yaml`, and then becomes the app's own command
([how it works](../../docs/features/deployments.md#an-app-that-gets-its-own-keys)). `deploy.sh` no longer
needs the app's keys, only the login of the store, which Compose hands over in `/run/secrets`. What to know:

- The image has to hold `sh` and `awk`, and for Infisical `curl` with the certificates it trusts. Docker Compose
  has to be 2.23.1 or newer.
- A store at `localhost` is refused, since that is the container itself. A relay on Docker's machine is
  `http://host.docker.internal:<port>`.
- A private file is mounted read-only. The user of the container has to own it.
- `@healthCommand` runs beside the app, without its keys.
- A process with no health check has to stay up for 15 seconds instead of 5, so a store that does not answer is not
  mistaken for a good start.
- After changing the login, run `docker compose up -d --force-recreate`. A changed key is read at the next start.

#### Where a restart rule differs from the systemd pack's

- **After `control.sh stop`**, both leave the process stopped, also after a reboot, until `start` or the next deploy.
- **After a reboot** with the app running, `always` starts again, as with systemd. `onFailure` and `never` may
  **not** start again, where systemd starts every enabled service: run `bash control.sh start`.
- **Between two restarts** Docker waits longer each time, up to a minute.
- **At a deployment**, Compose stops the old container before it starts the new one. The two never run side by
  side, so the port is closed until the new one listens.

### Which release is running

Each app's environment says which release it is, under the names the other deploy packs use:

| Variable | Value |
|---|---|
| `RELEASE_PROJECT`, `RELEASE_APP`, `RELEASE_ENVIRONMENT` | written in the file: the system, the app and the environment |
| `RELEASE_COMMIT`, `RELEASE_DEPLOY_COMMIT` | the commit of the checkout `deploy.sh` ran from |
| `RELEASE_VERSION` | the version of that checkout, [as `stamp.sh` reads it](../delivery/README.md#the-record-of-what-is-deployed) |
| `RELEASE_REPOSITORY` | its `origin` remote, any login dropped |

The last four say what was deployed from. How the image was built is in its labels. `docker compose up -d` or `docker compose run` by hand
leaves them empty unless you set them, and since they are part of an app's environment, a new value
makes Compose recreate the app's container.

**The record is in labels.** Every service says what it is (`dev.metaobjects.system`, `.app`, `.environment`,
`.deployment`, `.managed-by`), written in the file. The image says what it was built from: `build.sh` gives it
the standard `org.opencontainers.image.source`, `.revision`, `.version` and `.created`, and
`dev.metaobjects.model`. To see both for each container, running or stopped:

```
$ sh deploy/stamp.sh show compose tides-production-harbour-01
tides-production-harbour-01-web-1
  system        harbour::Tides
  app           harbour::Tides.web
  environment   harbour::Production
  deployment    harbour::tides-production
  source        https://git.harbour.example/tides.git
  revision      2414721…
  version       1.4.0
  created       2026-01-31T09:30:00Z
  model         sha256:…
  image         registry.harbour.example/tides/web@sha256:…
  image-id      sha256:…
  deployed-from 2414721…
  deployed      2026-02-01T07:59:12Z
  started       2026-02-01T08:00:00Z
```

`created` is the time of the commit the image was built from. `deployed` is when the container was created: it
survives a stop, a start and a reboot, and a deployment that changes nothing keeps it. `started` is its last start.

**Building.** `bash build.sh [--push] <app> [the arguments of docker build]` builds an app's image from the
checkout it is run in. An app whose model has a `build.dockerfile` needs no arguments when the generated files
are in the repository's root; generated in a folder of their own, give the folder to build as the last argument
(`build.sh web .` from the root), and `--file` with the path when the Dockerfile is not in that folder's root
(`build.sh web --file docker/Dockerfile .`). A Dockerfile that has the
line `COPY --from=metaobjects build-info.json ./` keeps the record inside the image too. That copy needs
Docker's `buildx` plugin; without it the image gets the labels only, and `build.sh` says so. A Dockerfile that uses
BuildKit features, such as `RUN --mount`, does not build without `buildx`. An image built some
other way still runs, and its record says which parts are missing.

**What runs is the image, not the tag.** `deploy.sh` pulls each app's image and gives Compose its digest, or its
id when it was built on that Docker host and never pushed. A tag moved later changes nothing until the next
deployment. A `digest` in the settings pins it in `compose.yaml` itself, so commands run by hand use it too.
`deploy.sh` checks a job's image too, and starts no job, so a later run uses what its tag names; the project's
README has the command that pins it. The databases and caches run by the version in the settings.

**Production.** `build.sh` and `deploy.sh` refuse a checkout with uncommitted changes, and `deploy.sh` an image
whose version says it was built from one; no setting allows it. `requireReleaseTag` also refuses a commit no
tag names, and an image `build.sh` did not build.

### What a cache grant limits

A cache grant limits reading and writing values, and only that. On Valkey, `SCAN`, `RANDOMKEY` and
`DBSIZE` still show a role the names and the number of keys outside its prefixes, because Valkey
cannot limit those commands by key pattern. Put no private data in a key's name, and where the names
themselves must stay private, use a separate `resource.keyValue`, which is a cache instance of its own.

## Start, stop and look

`control.sh` runs the apps of a project that `deploy.sh` deployed. It reaches Docker as `deploy.sh` does, needs
only bash, `docker` and, for a health page, `curl` where you run it, and needs neither MetaObjects nor Node.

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

The words, answers and exit codes are the [systemd pack's](../systemd/README.md#start-stop-and-look). A process
has the name of its Compose service.

- **`stop`** tells every process at the same moment, gives each its `@drainSeconds` (Docker's own 10
  seconds without one), says how long it took and whether the work was finished, and ends it after that.
  A stopped app stays stopped after a reboot, until `start` or the next deploy.
- **`start`** and **`restart`** wait for the health check `deploy.sh` uses, and exit 1 when it does not pass.
  They act on the containers `deploy.sh` made, so the same image runs, whatever its tag names by now.
- **`pause`** stops the processes marked [`@pausable`](../delivery/README.md), and nothing else. A deploy, a
  rollback and a reboot keep the pause, until `resume` starts them on the current release. The pause is an empty
  volume, `<project>-paused`, whose labels say since when and what: `docker volume prune --all` removes it. A
  queue is left alone. `start` and `restart` leave what is held alone. It exits 1 when a part cannot be held and 2
  when nothing can. A marked job is not held, because its schedule is one you keep. `docker compose up` by hand, and a
  `deploy.sh` from before the mark, start what is held.
- **A job**: `stop` ends a run in hand. Nothing here starts a job, so `start` and `restart` of one exit 2. A
  schedule you keep on the host yourself is not known to `control.sh`: stop that one too.
- **The project's databases and caches** are left alone by every word.
- **`status` and `logs`** only read.

## Go back a version

`deploy.sh` keeps each release that passed its health checks: the image of every app by its digest (by its id only when it was built locally and never pushed), and the version. When
an update fails its check, it starts the last good release again, waits until that is healthy, names both releases and
exits 1. When there is no earlier good release it says so and leaves what it started. When the old release fails its
check too, it says that.

To go back by hand:

- With no name, it starts the newest good release that does not run; again goes further back.
- `--list` shows the releases kept here, and which one runs.
- `<version>` is also a commit, or an image.

```bash
bash rollback.sh
bash rollback.sh --list
bash rollback.sh <version>
```

With no name it starts the newest kept release that passed its health checks, does not run now (Docker's containers
say which does, also after a deploy that was cut off) and was not left by an earlier rollback. A release that a later
start failed with is not chosen either. When there is none, it says so and changes nothing. Any kept release can be named.

**A try that stops before it starts anything changes nothing.** Every variable and image is asked for first, and an image is
fetched only when the Docker host does not have it. Only then are the releases marked that it goes away from.

**A release deployed during a pause is not kept as good** when the pause holds a process that `deploy.sh` checks: nothing
checked it. No rollback starts it by itself. `control.sh resume` does not change that, so run `deploy.sh` once more after
it. A release that was good before stays good through a rollback or a deploy during the pause.

It needs the same variables as `deploy.sh`, starts the kept image, builds and migrates nothing, and waits for the same
health check. Exit 0 means that the older release runs and is healthy, 1 that it does not or that there is none, 2 wrong use.

- **Five releases are kept.** Each record is an empty volume, `<project>-release-<time>`, whose labels say what ran;
  a rollback also creates an empty volume named `<project>-release-<time>-left`, and `docker volume prune --all`
  removes them both. Only an image that was built locally and never pushed has to stay on the Docker host; others are
  pulled again from their registry. For an older release, check out its commit, build it and run `deploy.sh`.
- **A release is the exact images, the version and the Compose file it ran with.** The variables come from your
  environment, as for `deploy.sh`. A job is not part of it: `docker compose run` uses the image its tag or variable names.
- **Change the checkout too** after going back: the next `deploy.sh` runs what that says.

**When an update changed a table.** A rollback changes code only: the database schema stays as the migration left it. So write each migration so that the
version before it still runs: add a column or a table in one release, and rename or drop the old one only in a later
release, once you will not go back past the one that stopped using it. Back up the database before
a migration that renames or drops something. If the older release cannot use the changed table, its health page may
still answer 200 while other pages fail. Deploy a fixed newer release, or stop the app, put the backup back and go
back: the project's generated `README.md` has the commands for its databases. That loses what was written since the backup.

## A throwaway test stack

An environment declared `purpose: test` and `lifespan: ephemeral` also gets `compose.test.yaml`,
whatever it is called. No other environment does, and its files do not change. It stands alone:
the same services, variables, secrets and `provision.sh` as `compose.yaml`, with

- each database's and cache's data on a tmpfs of at most 2 GiB, and each `resource.volume` a tmpfs
  volume of the same size, so nothing is written to a disk;
- PostgreSQL's `fsync`, `synchronous_commit` and `full_page_writes` off, and no cache persistence;
- each database and cache on 127.0.0.1 of the Docker host, on a free port Docker picks
  (`docker compose port db 5432` prints it), and so is each port a process of an app declares;
- no restart policy, so a server that stops stays stopped and the run sees it;
- a project name of its own (`<project>-test`), so it never takes the place of the standing one.

The project's `README.md` gives the commands, with a project name per run. Restarting a database or
cache empties it, so run `provision.sh` again after one. A volume is memory too: containers that
have it at the same time share it, and it is empty again once the last of them stops, a restart
included. Each app mounts it as in `compose.yaml`; an existing volume is replaced by an empty one in memory,
so a test run cannot touch its files. Compose leaves a volume alone that no service in its files mounts, also
on `docker compose down -v`. In the standing `compose.yaml` a volume keeps its data until you remove it.

## Not expressed

`unexpressed.md` lists, per project, what a single site cannot hold, so nobody reads its absence
as a decision: copies of a resource on other targets (nothing copies data between them; Compose
across sites is later work), a target's zones, an ephemeral environment's per-branch project, the
resources this pack does not start yet (object stores, documents, search, queues and streams, and
a database or cache on another product, or PostgreSQL older than 15), a
volume no service mounts, and each job's schedule (a host timer that runs it is not written). For
each process it lists what Compose keeps in part or not at all: a health page nothing asks between
deployments, a process with no page to ask, old and new running side by side, a restart rule that is
not kept over a reboot, a port of its own that it could not have, a public app that gets no
public address, and what a job's process says that a job cannot do.

**Response compression belongs on the proxy.** Neither the generated server nor `compose.yaml`
includes a reverse proxy or compresses HTTP responses. Enable `gzip` or `br` on the reverse
proxy, ingress, or host in front of the published port (see
[Keeping lists and responses small](../../docs/features/keeping-lists-small.md#who-compresses)).

## Refusals

| Code | When |
|---|---|
| `ERR_COMPOSE_SERVICE_CLASH` | Two services of one project would share a name (a resource and an app of one system spelled alike), two projects would share one directory, or one variable would hold two different values. Also a name that a project, service or script cannot carry, because it holds anything but letters, digits, `.`, `_` and `-`. Every case is listed |
| `ERR_COMPOSE_VOLUME` | A volume cannot be mounted as the settings have it: they name a `product` for it (this pack makes plain Docker volumes only), or a `hostPath` that is not absolute or not marked `provision: "existing"`, or the volume is kept on another target than the app that uses it. Every case is listed |
| `ERR_COMPOSE_KEYS` | An app with `loadKeys` cannot load its keys: a store with no `project` or no `path`, a store address that no container can reach, a process with no command to start, or no key in a store that can be asked. Every case is listed |

The names contract's `ERR_NAMES_CLASH` and the provisioning script's refusals reach the generator
unchanged. A model with no object is not generated at all by `meta gen` (plan row ES1).

## Tests

`typescript/test/`: the golden trees for Quillhaven setups B and C (the delivery pack's corpus) and
this pack's own two small estates: `fixtures/harbour/` (a durable cache with key prefixes and a group,
a volume, images with a repository, a job, PostgreSQL 16), also with a throwaway test
environment (`meta.trial.yaml`), and `fixtures/pilot/` (a service with a web part and a worker, one with a
port and no health page, and a job, each with a process); each provisioning script equal to the
delivery pack's; `docker compose config` on every `compose.yaml` and `compose.test.yaml`, with its variables set and with
one missing; ShellCheck on every `deploy.sh`, `build.sh` and `provision.sh`; `deploy.sh` run with a stand-in
`docker`, also with a snapshot server that answers and one that is down; its health checks run with stand-ins for
`docker`, `curl` and `ssh`. `MO_COMPOSE_LIVE=1` also runs the harbour project
on Docker (the database on tmpfs, removed afterwards): `provision.sh` twice, then each login and
cache user with its password, a cache restart, a volume that one app writes and another can only read, whose data outlives the app's container, and `deploy.sh`: an app with no health check and a
container that finishes by itself both count as deployed, and one that fails to start fails the script.
It runs the pilot project's `deploy.sh` too, on an image with no `curl` or `wget`: both processes start and pass
their checks, each comes back after a crash, the worker is stopped and finishes work that takes longer than
Docker's own 10 seconds, and a health page that answers 503 fails the script, which names the service and goes back to the release before.
`rollback.sh` runs there too, over a changed release and with none to go back to. Then it runs
every word of `control.sh` on that project, and `pause` over a deploy and a rollback. The web part is asked
without a break during `pause` and `resume`; a deploy replaces its container, paused or not. The reboot is not in the suite: it needs a Docker of its own to restart.
It also starts every golden `compose.test.yaml` unedited, waits until each service is healthy, checks
its tmpfs, ports and durability settings, and then whether the stack behaves as the model says:

- migrations (`fixtures/migrations/`) run as the role that owns the database, one of them hand-written,
  since nothing generates a materialized view;
- every role does each thing its grants allow and gets PostgreSQL's or Valkey's own permission error
  for the rest. The roles and grants come from the model (`stack-model.json`, which the pack's tests hold
  to it), so one added later is tried too, and a role the server has and the model does not fails;
- the export job (`fixtures/jobs/`, hand-written) refreshes that view and reads it, and a role with no
  grant there can do neither;
- a volume is shared memory, which one app writes and another can only read, and is gone with the stack;
- `provision.sh` run again, on a database the migrations have filled, changes no role, membership, grant,
  default privilege, owner, setting or cache user.

Not proved by these runs, because no pack starts them yet: object stores, SFTP, files and how a file's
completion is signalled, Kafka, MongoDB, OpenSearch and RabbitMQ.
Where an app's image is a variable, a stand-in image runs in its place; an app whose
image the model names is not started.

The `estate` lane runs those Docker checks (`scripts/ci-local.sh --only estate`), and fails rather
than skips without Docker under `--strict-toolchains`. `local-ci.yml`'s `packs` job runs it on the
pushes to `main` that select the TypeScript port, which a change under `packs/` does, and nightly.

## Ports

TypeScript only: the settings are read by the Node `meta` (ADR-0070), and the files are for a
project whatever language its apps are written in.
