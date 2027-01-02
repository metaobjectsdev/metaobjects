# Generate a deployment

Describe what your app is made of and where it runs, and generate the files that deploy it: Docker
Compose, systemd on a Linux server, Railway or Cloudflare. It works for an app in any language,
because it describes how the app is built and started and never reads its code.

**You need Node.js on the machine that generates, whatever language your app is written in.** The
deployment packs are npm packages. They are built and tested with Node 24. What they write are plain
files and shell scripts: the server and the running app need no Node and no MetaObjects, and the
machine that only runs the scripts needs Node for Railway and Cloudflare alone (their tools use `npm`
and `npx`).

The Railway pack is a **preview**: a minor version may change what you write. Which platform has been proven
on a live system is in the table under [What has been proven](#what-has-been-proven).

## The packs

| Install | For |
|---|---|
| `@metaobjectsdev/pack-delivery` | Always: the words for environments, locations, builds and processes |
| `@metaobjectsdev/pack-config` | Always for the example below: the app's settings and secrets, by name |
| `@metaobjectsdev/pack-compose` | Docker Compose on any machine with Docker |
| `@metaobjectsdev/pack-systemd` | A service on a Linux server, without containers |
| `@metaobjectsdev/pack-railway` | [Railway](https://railway.com) |
| `@metaobjectsdev/pack-cloudflare` | [Cloudflare](https://www.cloudflare.com) Workers and Pages: JavaScript Workers and static sites, not a Python or Java service |

A seventh pack, `@metaobjectsdev/pack-files`, is about record files and has nothing to do with
deployments ([its README](../../packs/files/README.md)). Terraform for AWS has begun as an eighth,
[`terraform-aws`](../../packs/terraform-aws/README.md): a preview that is not on npm yet and writes no apps.
Each pack has its own version and works with
`@metaobjectsdev/cli` 1.4.0 and later 1.x versions.

**If your app uses MetaObjects 1.3.x, keep the deployment in its own `deployment/` folder.** The packs need 1.4.0 and
do not install beside 1.3.x: npm stops with `ERESOLVE`.

## 1. Make a folder for the deployment

In the root of your app's repository:

```bash
mkdir deployment && cd deployment
npm init -y
npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/pack-config @metaobjectsdev/pack-delivery @metaobjectsdev/pack-compose
mkdir -p metaobjects .metaobjects
```

**A Python, Java, Kotlin, C# or Rust app needs this folder of its own.** Only the Node tool knows the
packs' words. If the deployment model sits in the folder your language's tool reads, that tool stops
with `ERR_UNKNOWN_TYPE` or `ERR_UNKNOWN_SUBTYPE`, on `environment.stage` for example. In a folder of
its own neither tool sees the other's files:

```
your-repo/
├── metaobjects/            your app's model, if it has one; read by your language's tool as before
├── deployment/             everything on this page; read by the Node tool only
│   ├── package.json
│   ├── metaobjects.config.ts
│   ├── metaobjects/meta.system.yaml
│   └── .metaobjects/settings.json
└── your code
```

An app needs no MetaObjects model of its own to use this. A TypeScript app may keep all of it in the
repository's root, beside its own model.

## 2. Say what the app is made of

`metaobjects/meta.system.yaml`. This example is a web service with one PostgreSQL database:

```yaml
metadata:
  package: acme::shop
  children:
    - organization.company: { name: Acme }
    # Where it may run, and in which environments.
    - location.jurisdiction:
        name: EU
        countries: [NL]
        children:
          - location.region: { name: West }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    # What the app reads from its environment, under the names it reads today.
    - object.settings:
        name: ShopSettings
        children:
          - field.string: { name: signingKey, required: true, secret: true, envName: SIGNING_KEY }
          - field.string: { name: logLevel, required: true, envName: LOG_LEVEL }
    # What the app is made of.
    - system.software:
        name: Shop
        owner: Acme
        children:
          - resource.rdb: { name: main }
          - role.service:
              name: web
              children:
                - grant.rdb: { resource: main, access: readWrite }
          - app.service:
              name: web
              runsAs: web
              public: true
              settings: [ShopSettings]
              children:
                - build.dockerfile: { path: Dockerfile, context: . }
                - runtime.process:
                    name: web
                    command: exec python -m http.server 8000 --directory app
                    port: 8000
                    healthPath: /health
    # Which system runs in which environment, and where.
    - deployment.system: { name: shop-production, system: Shop, environment: Production, locations: [EU.West] }
```

Change these for your app:

- **`command`** is how the process starts inside the built app, for example
  `exec uvicorn app.main:app --host 0.0.0.0 --port 8000` or `exec java -jar /app/app.jar`. It must listen
  on `0.0.0.0` in a container. A shell runs it (`/bin/sh -c` in a container), so `$NAME` is a variable of
  the app.
- **`port` and `healthPath`**: a page that answers 2xx when the app is well. The deploy script waits
  for it.
- **`build.dockerfile`**: the Dockerfile's path, from the repository's root. The packs do not write a
  Dockerfile. If your app has none, write one first, and list `deployment` in `.dockerignore`.
- **`object.settings`**: one field for each variable the app reads. `envName` is the variable's exact
  name. Give it `secret: true` when the value is a password or a key. Keep at least one group: a model
  with no object generates nothing.
- **A second process**, such as a worker, is another `runtime.process` of the same app. A scheduled job
  is an `app.job` with a `schedule`.
- **No database?** Leave out `resource.rdb` and the `grant.rdb`.

**The app gets its database's address in five variables**, named after the resource: `MAIN_HOST`,
`MAIN_PORT`, `MAIN_NAME`, `MAIN_USERNAME` and `MAIN_PASSWORD` for one called `main`. For a SQLite file
(`"product": "sqlite"`), only `MAIN_NAME` is passed — a file has no host, port, login or password. When your app reads
other names, or one address, set them in front of the `command`:

```yaml
# Spring Boot, with an application.properties that reads POSTGRES_URL, POSTGRES_USER and POSTGRES_PASS
command: POSTGRES_URL="jdbc:postgresql://$MAIN_HOST:$MAIN_PORT/$MAIN_NAME" POSTGRES_USER="$MAIN_USERNAME" POSTGRES_PASS="$MAIN_PASSWORD" exec java -jar /app/app.jar
# Python, with one DATABASE_URL
command: DATABASE_URL="postgresql://$MAIN_USERNAME:$MAIN_PASSWORD@$MAIN_HOST:$MAIN_PORT/$MAIN_NAME" exec uvicorn app.main:app --host 0.0.0.0 --port 8000
```

In one address, choose a password of letters and digits, or encode it: `@`, `/` and `:` mean something
there.

### Who makes the tables

The generated scripts make the database, its roles and their rights. **They make no tables and run no
migrations.** `access` on the grant says what the app may do:

- **The app makes its own tables when it starts** (Spring's `schema.sql`, Flyway or Alembic at startup):
  give it `access: owner`. With `readWrite` it may not create a table, and it fails to start.
  `npx meta verify` then warns `WARN_SERVICE_RUNS_AS_OWNER`. That is advice and nothing fails.
- **A separate step makes them**, which is safer: the app keeps `access: readWrite`, and a job with a role
  of its own owns the tables. Add these beside the app:

```yaml
          - role.service:
              name: migrator
              children:
                - grant.rdb: { resource: main, access: owner }
          - app.job:
              name: migrate
              runsAs: migrator
              children:
                - build.dockerfile: { path: Dockerfile, context: . }
                - runtime.process: { name: migrate, command: exec alembic upgrade head }
```

The job gets the same five `MAIN_*` variables, with its own user and password; set `DATABASE_URL` in front
of its command in the same way when it reads one. Nothing starts it by itself:
[Docker Compose, step by step](#docker-compose-step-by-step) says when you do.

The full list of words is in the [delivery](../../packs/delivery/README.md) and
[config](../../packs/config/README.md) packs' READMEs.

## 3. Name the generators

`metaobjects.config.ts`:

```ts
import { defineConfig } from "@metaobjectsdev/cli";
import { provider as config, envExampleFile, keyManifestFile } from "@metaobjectsdev/pack-config";
import { provider as delivery } from "@metaobjectsdev/pack-delivery";
import { provider as compose, composeFiles } from "@metaobjectsdev/pack-compose";

export default defineConfig({
  outDir: ".",
  providers: [config, delivery, compose],
  generators: [composeFiles(), envExampleFile(), keyManifestFile()],
});
```

For another platform, change the two `compose` names in the import, the provider and the generator:

| Platform | Import | Generator |
|---|---|---|
| Docker Compose | `provider as compose, composeFiles` from `@metaobjectsdev/pack-compose` | `composeFiles()` |
| systemd | `provider as systemd, systemdFiles` from `@metaobjectsdev/pack-systemd` | `systemdFiles()` |
| Railway | `provider as railway, railwayFiles` from `@metaobjectsdev/pack-railway` | `railwayFiles()` |
| Cloudflare | `provider as cloudflare, cloudflareFiles` from `@metaobjectsdev/pack-cloudflare` | `cloudflareFiles()` |

If the model in this folder has entities stored in a database table, add `dialect` to the config: `"postgres"`, or
`"sqlite"` for Cloudflare. Without it `meta gen` stops with `codegen config is missing dialect`.

Leave `outDir` at `"."`. With `".."` the files are written in the right place, but `meta verify` counts
your own files as generated ones and fails.

## 4. Say where it runs

`.metaobjects/settings.json` holds the machine, the products and the places your secrets are kept.
The model never does. Every target needs its `country`, a two-letter code from the jurisdiction's
`countries`.

### Docker Compose

```json
{
  "targets": { "server-1": { "platform": "docker", "country": "NL" } },
  "placement": [{ "target": "server-1" }],
  "platforms": { "docker": { "emitter": "compose" } },
  "resourceDefaults": { "docker": { "rdb": { "product": "postgres", "version": "18" } } },
  "secrets": {
    "stores": { "vault": { "product": "infisical", "project": "acme-shop", "env": "prod" } },
    "default": "vault",
    "generated": { "docker": "vault" },
    "adopted": "vault"
  },
  "environments": {
    "Production": {
      "settings": { "acme::shop::ShopSettings.logLevel": "info" }
    }
  }
}
```

### systemd

```json
{
  "targets": {
    "server-1": { "platform": "host", "host": "deploy@server-1.example", "scope": "system", "installRoot": "/opt/apps", "country": "NL" }
  },
  "placement": [{ "target": "server-1" }],
  "platforms": { "host": { "emitter": "systemd" } },
  "resourceDefaults": { "host": { "rdb": { "product": "postgres", "version": "18" } } },
  "secrets": {
    "stores": { "vault": { "product": "infisical", "project": "acme-shop", "env": "prod" } },
    "default": "vault",
    "generated": { "host": "vault" },
    "adopted": "vault"
  },
  "environments": {
    "Production": {
      "settings": { "acme::shop::ShopSettings.logLevel": "info" }
    }
  }
}
```

In the model, replace `build.dockerfile` by a build command that runs in the repository's root, such as
`build.command: { command: sh build.sh }`. `"host": "local"` with `"scope": "user"` and
`"installRoot": "~/apps"` installs on the machine you are on, without root. The database is made in a
PostgreSQL server that already runs on the host.

### Railway

```json
{
  "targets": { "railway-eu": { "platform": "railway", "project": "shop", "region": "europe-west4-drams3a", "country": "NL" } },
  "placement": [{ "target": "railway-eu" }],
  "platforms": { "railway": { "emitter": "railway-ts" } },
  "resourceDefaults": { "railway": { "rdb": { "product": "railway-postgres" } } },
  "secrets": {
    "stores": {
      "railway": { "product": "railway-sealed-variables" },
      "vault": { "product": "infisical", "project": "acme-shop", "env": "prod" }
    },
    "default": "vault",
    "generated": { "railway": "railway" },
    "adopted": "vault"
  },
  "environments": {
    "Production": {
      "settings": { "acme::shop::ShopSettings.logLevel": "info" },
      "apps": { "acme::shop::Shop.web": { "githubRepo": "acme/shop", "branch": "main" } },
      "hosts": { "acme::shop::Shop.web": "shop.example" }
    }
  }
}
```

Railway builds the app from the GitHub repository. To upload from your machine instead, use
`"source": "upload"` and keep these files in the repository's root (not in `deployment/`), because the
upload starts there. Without `hosts`, `deploy.sh` gives the app Railway's free address and prints it:

```json
  "environments": {
    "Production": {
      "settings": { "acme::shop::ShopSettings.logLevel": "info" },
      "apps": { "acme::shop::Shop.web": { "source": "upload" } }
    }
  }
```

With `generated` on the store `railway-sealed-variables`, the scripts make each database password on
Railway and nobody has to keep one.

### Cloudflare

Keep these files in the repository's root: Wrangler builds from there.

```json
{
  "targets": {
    "edge": { "platform": "cloudflare", "country": "NL", "accountId": "0123456789abcdef0123456789abcdef", "token": "SHOP_DEPLOY_TOKEN" }
  },
  "placement": [{ "target": "edge" }],
  "platforms": { "cloudflare": { "emitter": "wrangler" } },
  "resourceDefaults": { "cloudflare": { "rdb": { "product": "cloudflare-d1", "migrationsDir": "migrations" } } },
  "secrets": {
    "stores": { "vault": { "product": "infisical", "project": "acme-shop", "env": "prod" } },
    "default": "vault",
    "generated": { "cloudflare": "vault" },
    "adopted": "vault"
  },
  "environments": {
    "Production": {
      "settings": { "acme::shop::ShopSettings.logLevel": "info" },
      "apps": { "acme::shop::Shop.web": { "main": "src/index.ts", "compatibilityDate": "2026-07-01" } },
      "resources": { "acme::shop::Shop.main": { "databaseName": "shop", "databaseId": "00000000-0000-0000-0000-000000000000" } },
      "hosts": { "acme::shop::Shop.web": "shop.example" }
    }
  }
}
```

In the model, leave out `build.dockerfile` and `runtime.process`: a Worker has neither. `accountId` and
`databaseId` are your own; `npx wrangler d1 create shop` prints the second.

**A store is a name for a place, and it holds no value.** `product` can be the one you use (`infisical`,
`openbao`, `1password` or another word); it is printed in the lists of what has to be set. The `secrets`
block is needed even when you have no store and only export variables. Then say that:
`"stores": { "by-hand": { "product": "exported-by-hand" } }`, with `by-hand` in place of `vault` below it.
All settings are in [Settings](settings.md).

## 5. Generate and check

```bash
npx meta gen
npx meta verify
```

`npx meta verify` exits 0 when the generated files are what the model says. Run it in CI, and it fails
when somebody edits one by hand. A mistake in the settings, such as a name that is not in the model, is
an error there and names the line to change. It prints a long report: `exitCode: 0` in it, and the
command's own exit code, mean it passed. `meta gen` ends with a hint to run `npx tsc`, which is for
TypeScript projects only.

For Compose this writes:

```
deploy/docker/production/shop/server-1/
├── README.md         every variable to set, what is healthy, how to run each step by hand
├── compose.yaml
├── build.sh          builds the app's image and labels it with its commit
├── provision.sh      starts the database and makes its roles, users and grants
├── deploy.sh         provisions, starts the app, waits for its health page
├── rollback.sh       goes back to an earlier release
└── control.sh        status, start, stop, restart, logs
deploy/docker/unexpressed.md   what the files cannot hold, and what to do by hand
.env.example          every variable the app reads
keys.manifest.json    the same as JSON
```

**Read `unexpressed.md` and the generated `README.md` before the first deployment.** They are written
for your app. Commit everything `meta gen` wrote, with this `.gitignore` in the deployment folder:

```
node_modules/
.metaobjects/.gen-state/*
!.metaobjects/.gen-state/.hashes/
```

## 6. Deploy

### Secrets

**The scripts read each secret from the environment variable of its name.** They print no value, put
none on a command line and write none to a file. So any secret store works, through its own command that
runs a program with the store's keys in its environment. (A store read from a private file, or an app that
[gets its own keys](#an-app-that-gets-its-own-keys) when it starts, are the other two ways.)

```bash
infisical run --env=prod -- bash deploy.sh
```

With 1Password, a file of references:

```bash
op run --env-file=prod.env -- bash deploy.sh
```

Without a store, `export` the variables in the shell that runs the script. The generated `README.md` (or
the skill file, for Railway and Cloudflare) names each one. Three things to know:

- Everything the script starts sees that environment, a build step included. Give the store's command the
  keys of this deployment only.
- Two keys with one name in two stores cannot both be read in one environment, so generation refuses
  them. Give one another name. The names the scripts use themselves (`TOKEN`, `HOST`, `ENVIRONMENT` and a
  few more) cannot name a key either.
- systemd is the exception: whoever runs the server writes the app's variables once, in the file the
  generated `README.md` names, and `deploy.sh` never sees them. With
  [`loadKeys`](#an-app-that-gets-its-own-keys) that file holds the login of the store instead of the keys.

`"reader": "keys-axi"` on an Infisical store makes the scripts fetch each key themselves with a tool of
that name. It is for teams that have it, and nothing needs it. `"reader": "file"` makes them read the keys
from a private file ([below](#where-the-keys-are-kept)).

### An app that gets its own keys

Without more settings, whoever deploys has every key in the shell, or types them into a file on the server.
With `"loadKeys": true` the app gets its own keys instead, each time it starts:

```json
"secrets": {
  "stores": { "vault": { "product": "infisical", "project": "shop", "env": "prod" } },
  "adopted": "vault"
},
"apps": { "acme::shop::Shop.web": { "loadKeys": true } }
```

`meta gen` then writes a start script for that app, `load-keys.sh`, and the app's own command runs through it. The
app reads environment variables as before, so nothing in it changes, whatever language it is written in. The script

- asks for the app's own keys, by name, and for no other;
- stops the start when the store does not answer within 10 seconds or refuses, or when a required key is not
  there. The app's log names the setting, never a value;
- leaves out an optional setting the store does not have, or gives it its default;
- writes no value to a file, a log or a command line, and then becomes the app's own command, so signals and the
  exit code are the app's.

A setting is optional when its field in the `object.settings` group is not `required`. Set `loadKeys` for one app,
for one environment (`environments.<environment>.apps.<app>`), or for every app of a purpose. Leave it out and
nothing changes.

When you switch it on for an app that runs already, keep its old variables where they are until the new release is good:
a release from before the switch still needs them, should you [go back](#7-go-back-a-version) to it.

#### Where the keys are kept

The list of keys is in the model. The store is a setting of each environment, so changing the store changes
`settings.json` and nothing else.

| Store | Setting | Compose and systemd | Railway and Cloudflare |
|---|---|---|---|
| Infisical, online or a relay near the app | `"product": "infisical"`, `project`, `env`, and `url` when it is not Infisical's own | the app asks when it starts | `sync-secrets.sh` copies the keys there, run through `infisical run` |
| A private file, when you have no online store | `"product": "env-file"`, `path` | the app reads it when it starts | `sync-secrets.sh` reads it, with `"reader": "file"` |
| The platform's own variables | none | not there | the app reads them as it always did, and they are checked first |

**Infisical** needs a login: a [machine identity](https://infisical.com/docs/documentation/platform/identities/universal-auth)
that may read these keys and no more. It is never in the model, the settings or a generated file. The app's `README.md` names
the two variables that hold it, such as `KEYS_VAULT_CLIENT_ID` and `KEYS_VAULT_CLIENT_SECRET`, and where to put them.

**A private file** has one `NAME=value` a line and stays out of the repository. Only its owner may read it (mode 600);
a file others can read is refused. An app that reads it can read all of it, so give apps that must not
see each other's keys a file, and a store, each.

**Railway and Cloudflare** hold the keys themselves, so an app there asks no store. On Railway the start command
checks that every required key is there, and stops with the name of one that is not. Cloudflare runs no command before a
Worker, so `deploy.sh` checks, and deploys nothing when a key is missing.

Two stores may be two parts of one environment, also of one Infisical project: each key is asked for in its own store.

### What each platform needs

| Platform | On the machine that runs the scripts | First deployment |
|---|---|---|
| Docker Compose | `docker` with Compose, `git`, `curl` | below |
| systemd | `git`, `ssh`; a server with `sudo` without a password, or root | [below](#systemd-step-by-step) |
| Railway | `railway` (logged in, with an SSH key registered), `git`, `jq`, `npm`, `curl`. Make the project first: `railway init --name shop` | `bash deploy/railway/shop/deploy.sh production --first` |
| Cloudflare | `npx`, `git`, `jq`, `curl`; an API token that may deploy | `bash deploy/cloudflare/shop-web/deploy.sh production` |

**Docker's `buildx` add-on** is needed by `build.sh` when your Dockerfile uses BuildKit features, such as
`RUN --mount` or `COPY --link`, or copies in the build record (`COPY --from=metaobjects build-info.json ./`).
A plain Dockerfile builds without it. Docker Desktop and Docker's own packages include it; some Linux
distributions package it apart (`docker-buildx`). `docker buildx version` says whether you have it.

### Docker Compose, step by step

From the root of the app's repository, with everything committed (production refuses uncommitted
changes). `SHOP_WEB_IMAGE` is the image's name, also used by `deploy.sh`; `build.sh`'s last
argument is the folder to build — the repository:

```bash
export SHOP_WEB_IMAGE=registry.example/shop:1
D=deployment/deploy/docker/production/shop/server-1
bash $D/build.sh web .
infisical run --env=prod -- bash $D/deploy.sh
bash $D/control.sh status
```

- **The first line that looks like an error is not one.** For an image you built here and never pushed,
  `deploy.sh` prints Docker's `pull access denied`, and then that it uses the copy on this machine.
- **A Dockerfile that is not in the root** needs its path given again, because `build.sh web .` reads
  `./Dockerfile` whatever the model says: `build.sh web --file docker/Dockerfile .`
- **To deploy to another machine**, `export DOCKER_HOST=ssh://deploy@server-1.example` first, for both
  scripts. Or build here, `build.sh --push web .` to a registry, and deploy there.
- **The app's port is open on `127.0.0.1` of that machine only.** Put your own reverse proxy with TLS in
  front of it.
- **The keys** for this example are `SHOP_MAIN_ADMIN_PASSWORD`, `SHOP_WEB_MAIN_PASSWORD` and
  `SIGNING_KEY`. You choose the two passwords; `provision.sh` gives them to the database.

**With the migration job** of [Who makes the tables](#who-makes-the-tables), make the tables before the app
starts. Also export `SHOP_MIGRATE_IMAGE`, the same image, and `SHOP_MIGRATOR_MAIN_PASSWORD`.
The database and its roles:

```bash
bash $D/provision.sh
```

The tables:

```bash
docker compose -f $D/compose.yaml run --rm migrate
```

The app:

```bash
bash $D/deploy.sh
```

Run the same three at each later deployment, all with the same variables set.

**Give every version an image tag of its own.** When an update fails its health check, `deploy.sh` starts the last good
release again, says which one runs, and exits 1. To go back by hand, see [Go back a version](#7-go-back-a-version).

**To remove it**, with the same variables set, because Compose reads the whole file first.
This keeps the database's data:

```bash
docker compose -f $D/compose.yaml down
```

This DELETES the database's data too:

```bash
docker compose -f $D/compose.yaml down --volumes
```

### systemd, step by step

For the example, from the root of the app's repository, with everything committed. `deploy@server-1.example` is the
`host` of the settings, and `$D/main` and `$D/web` are the database and the app: `provision.sh`
creates the database, its roles and their passwords; `deploy.sh` builds the commit, copies it,
starts it, and waits for its health page:

```bash
D=deployment/deploy/host/production/shop/server-1
ssh deploy@server-1.example 'sudo install -d /opt/apps/shop-production-web'
ssh -t deploy@server-1.example 'sudo install -m 600 /dev/null /opt/apps/shop-production-web/app.env && sudo nano /opt/apps/shop-production-web/app.env'
bash $D/main/provision.sh
bash $D/web/deploy.sh
bash $D/web/control.sh status
```

- **`app.env` holds one `NAME=value` line for each variable** that `$D/web/README.md` lists, the database's password
  included. You choose that password; `provision.sh` gives it to the database.
- **Later deployments** need `deploy.sh` alone. `bash $D/web/deploy.sh <commit or tag>` deploys that one.
- **Tables**: name the command that makes them as the app's `migrate` in the settings
  (`"apps": { "acme::shop::Shop.web": { "migrate": "sh migrate.sh" } }`). `deploy.sh` then backs up the database and runs it
  before each new release starts. `beforeMigrate` and `afterMigrate` name [scripts of your own](../../packs/systemd/README.md#scripts-around-the-database-change)
  to run around it.
- **A failed health check goes back by itself** to the release that ran before, and `deploy.sh` exits 1. The database is
  not changed back.
- **Protections and limits** are settings of the app: `"lockdown": true` keeps it out of everything it was not given,
  `"memoryMax": "512M"` limits its memory, and `loadCredentials` hands it private files. Others start it after the database, repeat a job at an interval or make
  up a missed run. All are in the [pack's README](../../packs/systemd/README.md#private-files-protections-limits-and-timers), which also
  says how to generate [only the units](../../packs/systemd/README.md#only-the-units) for an app you put on the server yourself.

## 7. Go back a version

Every platform has the same script beside `deploy.sh`:

| Platform | The last good release | One you name | The list |
|---|---|---|---|
| Docker Compose, systemd | `bash $D/rollback.sh` | `bash $D/rollback.sh <version or commit>` | `bash $D/rollback.sh --list` |
| Railway | `bash …/rollback.sh production` | `bash …/rollback.sh production <version or commit>` | `bash …/rollback.sh production --list` |
| Cloudflare | not chosen for you | `bash …/rollback.sh production <version or commit>` | `bash …/rollback.sh production --list` |

With no name, the script starts the newest release that passed its health check, does not run now and was not left by an
earlier rollback. When there is none it says so and changes nothing. Cloudflare does not say which release was healthy,
so there `rollback.sh production` changes nothing, lists the releases to name one of and exits 2.

On Compose and systemd, a release first deployed while `control.sh pause` holds a process with a health check was not
checked, so the script does not start it by itself. After `control.sh resume`, run `deploy.sh` once more to have it
checked. When a try stops before it starts anything, as with a variable that is not set, nothing has changed: put that
right and run the same command again.

For systemd it is `$D/web/rollback.sh`, one for each app. On Railway add `--service <service>` when there are several.

It starts a release the platform still has, builds nothing, waits until it is healthy, and exits 1 when it is not. On
Compose, systemd and Railway, run it again to go further back. For a release that is no longer kept, check out its commit and deploy it. After going back,
fix the code before the next `deploy.sh`: that deploys what the checkout says.

**When an update fails its health check**, nobody has to run it. Compose and systemd start the last good release again.
On Railway a release that is not healthy never takes over, except for a service with a volume. On Cloudflare the new
version stays: run `rollback.sh` and name the release to go back to.

### When the update changed a table

**Going back never changes the database.** The older release starts on the tables as the newer one left them. On systemd, two settings of the app make
it [stop instead](../../packs/systemd/README.md#undo-looks-at-the-database) when the database has a change the older release does not know. So:

1. **Add first, remove later.** Add a column or a table in one release. Rename or drop the old one only in a later
   release, once you will not go back past the one that stopped using it. The older release then still works.
2. **Back up before a migration that renames or drops something.** On systemd, `deploy.sh` backs up the database first when
   it runs the app's `migrate`. On Compose, the generated `README.md` has the command.
3. **If the older release cannot use the changed table**, its health page may still answer 200 while other pages fail, so
   look at the app itself. The safest way out is a fixed newer release. The other is to stop the app, put the backup back
   and run `rollback.sh <version>`; the generated `README.md` has these commands too. That loses everything written since
   the backup.

A table that only the newer release created is not in that backup. Drop it before you put the backup back, or the newer
release's migration fails on it the next time.

## What has been proven

| Platform | Generated, checked and run in tests | On a live system |
|---|---|---|
| Cloudflare | yes, against stand-ins for Cloudflare | **yes**: apps of a downstream consumer run on it |
| Docker Compose | yes, on a real Docker | **yes**: Miniflux (Go, PostgreSQL), updated and rolled back, on one machine |
| systemd | yes, on a real systemd in a container | **yes**: Spring Petclinic (Java, PostgreSQL), updated and rolled back, on one Debian 13 server |
| Railway | yes, against a stand-in for Railway | **yes, in a trial**: Spring Petclinic (Java, PostgreSQL), updated and rolled back, in one project on Railway's free address |

Try Railway on a test environment first, and read each plan before you confirm it. `rollback.sh` has been run
against stand-ins only for Cloudflare. The labels are in [Stability labels](stability-labels.md).

## Read on

- [Settings](settings.md): every block of `settings.json`
- The packs: [delivery](../../packs/delivery/README.md), [config](../../packs/config/README.md),
  [compose](../../packs/compose/README.md), [systemd](../../packs/systemd/README.md),
  [railway](../../packs/railway/README.md), [cloudflare](../../packs/cloudflare/README.md)
- [Send the model to a server at each deployment](metadata-snapshot-format.md#sending-it-from-a-deploy-script)
