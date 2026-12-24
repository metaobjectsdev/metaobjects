# compose pack

Docker Compose, one site (round 2 design slice 8, part 1; plan row C1). For every target whose
platform's `emitter` setting is `compose`, the pack writes a Compose project per environment and
system that starts the system's relational databases (PostgreSQL) and key-value stores (Valkey),
declares its volumes, runs its apps, and sets up each role, user and password from the grants.
Preview, TypeScript only (ADR-0069). It registers no vocabulary of its own.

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
    ├── provision.sh                             when the project starts a database or cache
    ├── provision/<database>.sql                 the delivery pack's script for each database
    └── README.md                                how to run it, and every variable with its store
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
- **`resource.volume`**: a named volume. No service mounts it: the model does not say which app
  uses a volume.
- **`app.service` and `app.job`**: the image is `build.image`'s repository with the settings'
  `tag`, or a required `<SYSTEM>_<APP>_IMAGE` variable; the environment is the names contract's
  variables, with each host and port pointing at the project's own service, each fixed value
  written, each secret a required variable named after its key, the app's own `variables` from the settings, and every other value (an output
  of a resource this pack does not start, an API address the settings do not give) a required
  variable. A job is in the `jobs` profile: `docker compose run --rm <job>` starts it. Each app
  waits for the database and cache it uses to be healthy. `replicas` from the settings becomes
  `deploy.replicas`. `app.client` is not run.

Every required value is written `${NAME:?}`, so any `docker compose` command stops and names the
first one missing; nothing secret is written into a file.

`provision.sh` starts the project's databases and caches (`docker compose up -d --wait`), runs
each database's script through `psql` over the container's local socket, sets each login's
password, and creates a Valkey user per role holding a `grant.keyValue` on a cache, restricted to
its key prefixes, with `+@read` (and `+@write` for `readWrite`), then `ACL SAVE`. Beside a prefix
the role writes, one it only reads is `%R~<prefix>*`, so the write does not reach it. Every password
is read from the environment and passed into the container by name, or on valkey-cli's input,
never as an argument. Running it again changes nothing. Run it before `docker compose up -d`, and
again after any command that recreates a database or cache.

`deploy.sh` deploys the project from a git checkout: it sets the release variables below, runs
`provision.sh` when there is one, then `docker compose up -d`, and waits until each service that keeps
running runs, and is healthy where it has a health check. A step that fails ends the script with that
step's exit status. A service you add that finishes by itself is started and not waited for. An app has
no health check here, so one that starts and then keeps crashing is not noticed. A project with nothing
but jobs has nothing to start, and the script says so. Both steps still run by hand.

When the settings name a `snapshotServer`, `deploy.sh` ends by sending the
[metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
to it. A failure there is a warning and never a failed deployment.

### Which release is running

Each app's environment says which release it is, under the names the other deploy packs use:

| Variable | Value |
|---|---|
| `RELEASE_PROJECT`, `RELEASE_APP`, `RELEASE_ENVIRONMENT` | written in the file: the system, the app and the environment |
| `RELEASE_COMMIT`, `RELEASE_DEPLOY_COMMIT` | the commit of the checkout `deploy.sh` ran from |
| `RELEASE_VERSION` | `git describe --tags --always --dirty` of that checkout |
| `RELEASE_REPOSITORY` | its `origin` remote, any login dropped |

The last four say what was deployed from, not how the image was built: Compose runs an image built
elsewhere, and its tag is in the settings. `docker compose up -d` or `docker compose run` by hand
leaves them empty unless you set them, and since they are part of an app's environment, a new value
makes Compose recreate the app's container.

### What a cache grant limits

A cache grant limits reading and writing values, and only that. On Valkey, `SCAN`, `RANDOMKEY` and
`DBSIZE` still show a role the names and the number of keys outside its prefixes, because Valkey
cannot limit those commands by key pattern. Put no private data in a key's name, and where the names
themselves must stay private, use a separate `resource.keyValue`, which is a cache instance of its own.

## A throwaway test stack

An environment declared `purpose: test` and `lifespan: ephemeral` also gets `compose.test.yaml`,
whatever it is called. No other environment does, and its files do not change. It stands alone:
the same services, variables, secrets and `provision.sh` as `compose.yaml`, with

- each database's and cache's data on a tmpfs of at most 2 GiB, and each `resource.volume` a tmpfs
  volume of the same size, so nothing is written to a disk;
- PostgreSQL's `fsync`, `synchronous_commit` and `full_page_writes` off, and no cache persistence;
- each database and cache on 127.0.0.1 of the Docker host, on a free port Docker picks
  (`docker compose port db 5432` prints it). An app publishes no port: the model names none;
- no restart policy, so a server that stops stays stopped and the run sees it;
- a project name of its own (`<project>-test`), so it never takes the place of the standing one.

The project's `README.md` gives the commands, with a project name per run. Restarting a database or
cache empties it, so run `provision.sh` again after one. A volume is memory too: containers that
have it at the same time share it, and it is empty again once the last of them stops, a restart
included. No service mounts it here either, so add the mount in a file of your own, and give that file
to `docker compose down -v` as well: Compose leaves a volume alone that no service in its files mounts.
In the standing `compose.yaml` a volume keeps its data until you remove it.

## Not expressed

`unexpressed.md` lists, per project, what a single site cannot hold, so nobody reads its absence
as a decision: copies of a resource on other targets (nothing copies data between them; Compose
across sites is later work), a target's zones, an ephemeral environment's per-branch project, the
resources this pack does not start yet (object stores, documents, search, queues and streams, and
a database or cache on another product, or PostgreSQL older than 15), a group's key-value grant
(Valkey has no groups, and the names contract gives its members no variables for it), a
volume no service mounts, and each job's schedule (a host timer that runs it is not written).

## Refusals

| Code | When |
|---|---|
| `ERR_COMPOSE_SERVICE_CLASH` | Two services of one project would share a name (a resource and an app of one system spelled alike), two projects would share one directory, or one variable would hold two different values. Every case is listed |

The names contract's `ERR_NAMES_CLASH` and the provisioning script's refusals reach the generator
unchanged. A model with no object is not generated at all by `meta gen` (plan row ES1).

## Tests

`typescript/test/`: the golden trees for Quillhaven setups B and C (the delivery pack's corpus) and
this pack's own small estate (`fixtures/harbour/`: a durable cache with key prefixes and a group,
a volume, images with a repository, a job, PostgreSQL 16), the latter also with a throwaway test
environment (`meta.trial.yaml`); each provisioning script equal to the
delivery pack's; `docker compose config` on every `compose.yaml` and `compose.test.yaml`, with its variables set and with
one missing; ShellCheck on every `deploy.sh` and `provision.sh`; `deploy.sh` run with a stand-in
`docker`, also with a snapshot server that answers and one that is down. `MO_COMPOSE_LIVE=1` also runs the harbour project
on Docker (the database on tmpfs, removed afterwards): `provision.sh` twice, then each login and
cache user with its password, a cache restart, a volume whose data outlives the app's container, and `deploy.sh`: an app with no health check and a
container that finishes by itself both count as deployed, and one that fails to start fails the script.
It also starts every golden `compose.test.yaml` unedited, waits until each service is healthy, checks
its tmpfs, ports and durability settings, and then whether the stack behaves as the model says:

- migrations (`fixtures/migrations/`) run as the role that owns the database, one of them hand-written,
  since nothing generates a materialized view;
- every role does each thing its grants allow and gets PostgreSQL's or Valkey's own permission error
  for the rest. The roles and grants come from the model (`stack-model.json`, which the pack's tests hold
  to it), so one added later is tried too, and a role the server has and the model does not fails;
- the export job (`fixtures/jobs/`, hand-written) refreshes that view and reads it, and a role with no
  grant there can do neither;
- a volume is shared memory and is gone with the stack;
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
