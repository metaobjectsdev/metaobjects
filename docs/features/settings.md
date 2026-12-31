# Settings: platform, product, size and secret store

The model says what runs and what is kept, in which environment and at which locations. It never
names a platform, a product, a size or a secret store. Those are **settings**, and they live in
their own file, `.metaobjects/settings.json`, beside `config.json` (ADR-0070, calls 5 and 13).

**TypeScript only, and experimental.** Only TypeScript reads the settings file, so no other port's
config reader changes and `config.json` gains no keys. The reader and the resolver ship in
`@metaobjectsdev/sdk` in 1.4.0. The independent packs' generators read them (Compose, systemd,
Railway, Cloudflare and the config pack; install them from npm as [Generate a deployment](deployments.md) shows), and the file's shape may change in a minor release while the systems
work lands. A project with no settings file has no settings,
and nothing changes for it.

## The file

```json
{
  "extends": "../estate/settings.json",
  "targets": {
    "lab": { "platform": "docker", "host": "lab-01.example", "country": "NL" }
  },
  "platforms": {
    "docker": { "emitter": "compose" }
  },
  "resourceDefaults": {
    "docker": { "rdb": { "product": "postgres", "version": "18" } }
  },
  "purposes": {
    "production": { "replicas": 2, "rdb": { "backupDays": 35 } }
  },
  "environments": {
    "Production": {
      "apps": { "shop::Shop.api": { "replicas": 4 } },
      "provisions": { "shop-db": { "backupDays": 14 } }
    }
  },
  "secrets": {
    "stores": { "vault": { "product": "openbao", "address": "https://bao.example" } },
    "generated": { "docker": "vault" },
    "adopted": "vault"
  }
}
```

| Block | Says | Keyed by |
|---|---|---|
| `extends` | Another settings file this one builds on: a path relative to this file, or a package specifier | |
| `targets` | The places things can be put: a `platform`, a `country`, the platform's `region` and `zones`, and the platform's own identifiers (`account`, `project`, `host`) | A name you choose |
| `platforms` | For each platform, its `emitter`, and how it runs apps, schedules jobs and routes traffic | Platform |
| `resourceDefaults` | The `product` and `version` for each kind of resource | Platform, then resource kind |
| `purposes` | Sizes and counts for every environment of that purpose: plain values for apps, a block per resource kind | `production`, `staging`, `test`, `development` |
| `apps` | One app's settings across every environment (e.g. `consumerGroup`, `replicas`, `memoryMb`), above generator defaults and below purpose and environment | `pkg::System.app` |
| `environments` | What differs in one environment: an app's size or tag (`apps`), a resource's name, `provision` or sizes (`resources`), a provision's size (`provisions`), public `hosts`, route `paths` (list of path patterns beside `hosts`), API `addresses`, values for `object.settings` fields (`settings`, keyed `pkg::Group.field`), an app's own `variables`, and the store that keeps its adopted keys (`secrets.adopted`) | Environment, then node or setting name |
| `resources` | One resource's own settings over its platform's defaults: its `product`, physical `name`, `provision` (`create` or `existing`), `backupSchedule` and `backupDays`; for a volume, its `mountPath` and `hostPath` | `pkg::System.resource` |
| `placement` | Which target a location means: a list of rules, each a `target` and any of `location`, `purpose`, `environment` and `system`. The narrowest matching rule wins | |
| `secrets` | The `stores`; which one keeps generated credentials for each platform (`generated`) or for one target (`targets`); which keeps adopted keys (`adopted`); which a developer's tools use when no environment is named (`default`) | |
| `credentials` | Where a declared credential's key is kept: its name in the store (`key`) and the store (`store`). Absent, the name is derived (`<SYSTEM>_<CREDENTIAL>`) and the store is the one for adopted keys. Never a value | `pkg::System.credential` |
| `snapshotServer` | The server a generated deploy script [sends the metadata snapshot to](metadata-snapshot-format.md#sending-it-from-a-deploy-script) once the deployment has succeeded: its `address`, the name of the `key` its token is kept under, and the `store` that keeps the key (absent, `secrets.default`). Never the token. Absent, nothing is sent | |

A resource's block may hold more than `product` and `version`: every pack shares six reserved
resource keys, and each pack may declare its own (such as systemd's cluster `port` and `admin`;
see `packs/systemd/README.md`):

| Key | Means |
|---|---|
| `name` | The resource's physical name in this environment (database, bucket, queue or volume name), overriding the default from `names.json`; the app's variable then holds this name. Letters, digits, `_`, `.` and `-` only, not starting with `.` or `-`; anything else is refused |
| `provision` | `"create"` (default) or `"existing"`; any other value is refused. When `"existing"`, every deploy pack omits creation, backup and removal and still wires its address and names |
| `mountPath` | A `resource.volume` only: the absolute path inside each container that mounts it. Absent, `/mnt/<volume>` in kebab case. The app reads the path from `<VOLUME>_PATH` either way |
| `hostPath` | A `resource.volume` with `provision: "existing"` on a target that is a host: the absolute path of the directory that already holds the files. Read by the packs that run on a host (systemd, and Compose for a bind mount) |
| `backupSchedule` | Five-field cron expression in UTC for scheduled backups (replaces `backup`, which is refused naming `backupSchedule`) |
| `backupDays` | Whole number of days backups are kept; `0` turns backups off (replaces `keepBackups`, which is refused naming `backupDays`). Platforms that cannot configure backups note them in `unexpressed.md` |

On an app (`apps.<app>`, `purposes.<purpose>`, or `environments.<Env>.apps.<app>`), `consumerGroup`
overrides the derived `<system>.<app>` consumer group name.

`fileTransports` is accepted so a complete settings file loads, and is read by a later 1.4.0
change. Any other top-level key is an error.

**Keys name nodes.** An app's and a resource's key is its full address (`pkg::System.app`,
`pkg::System.resource`), and so is a credential's (`pkg::System.credential`); a full address where a bare name belongs (an environment's key, a
`borrow`) names nothing. A location or system may be named with or without its package. A key that
names no node is `ERR_SETTING_NAMES_NOTHING` (see "Checked against the model").

## An app's settings groups and own variables

Most of what an app reads follows from the model: a grant on a database or a cache gives its
connection, a grant on an API gives its address and credential, and `app @settings` (from
`@metaobjectsdev/pack-config`) links an app to one or more concrete `object.settings` groups.

Every field of each named group becomes a variable of that app — in `names.json`, in `.env.example`,
and in every platform pack — under the config pack's single naming rule (`@envName`, else
`<GROUP>_<FIELD>`). Per-environment values for those settings go under
`environments.<environment>.settings`, keyed `pkg::Group.field`, so one value serves every app in
that environment that names the group:

```json
"environments": {
  "Production": {
    "settings": {
      "corvid::wayfinder::Routing.tenantId": "quillhaven-prod",
      "corvid::wayfinder::Routing.maxStops": 500
    },
    "variables": {
      "corvid::wayfinder::Wayfinder.planner": { "LOG_LEVEL": "info", "MAIL_KEY": { "key": "WAYFINDER_MAIL_KEY" } }
    },
    "secrets": { "adopted": "production" }
  }
}
```

Precedence, most specific wins: the model's `@default`, then `environments.<Env>.settings`, then
`environments.<Env>.variables.<app>`. Values in `environments.<Env>.settings` (and per-app
overrides in `variables.<app>` for a linked setting) are checked against the field's type and
validators (`ERR_SETTING_INVALID_VALUE`). A key that names no concrete `object.settings` field is
`ERR_SETTING_NAMES_NOTHING`. A plain value for a `@secret` field is `ERR_SECRET_VALUE_IN_SETTINGS`
— its value comes from the adopted secret store under its derived env name (or `{ "key": "..." }`
to use another store key name). A `@required` non-secret setting with no `@default` and no value
in an environment where a consumer app is deployed is refused (`ERR_SETTING_REQUIRED`) naming the
exact `environments.<Env>.settings["pkg::Group.field"]` key to add.

For loose variables that do not belong to a settings group, `environments.<environment>.variables`
keeps working as before: a plain value is written into the generated files, and `{ "key": "..." }`
names a secret in the adopted store (`environments.<Env>.secrets.adopted`, else `secrets.adopted`).
Two sources giving one variable name for one app (grants, API calls, `app @settings` groups,
`RELEASE_...`, or `variables.<app>` colliding with a grant, API or `RELEASE_...`) are refused with
`ERR_NAMES_CLASH`, naming both. An app that names no settings group gets what it got before.

`@phase: build` settings are passed as build arguments where a platform builds the app (Docker
`--build-arg` in Compose `build.sh` for `build.dockerfile`, service `env` on Railway repo/upload
builds, exported build env in Cloudflare Pages and systemd `build.command`); where a platform or
build mode cannot pass a build variable (pre-built `build.image`, Cloudflare Workers, or build-time
secrets that must not be written to disk or image layers), its `unexpressed.md` notes say so.

## `extends` and the layers

A settings file may extend a shared estate file, which may extend another. The files merge key
by key and the nearer file wins, so a fleet-wide upgrade from Postgres 18 to 19 is one line in the
shared file. Arrays replace rather than append. Each file may leave out what the file it extends
supplies; the merged result must be complete. `extends` takes a path relative to the file, or a
package specifier: an estate's shared settings usually live in another repository, and a published
package is how a project reaches them, as with tsconfig's `extends`.

On top of the merged file, one value for one node comes from these layers, lowest first:

| Layer | From |
|---|---|
| `generator` | The default the generator passes in |
| `resourceDefaults` | `resourceDefaults.<platform>.<kind>`, for a resource |
| `resource` / `app` | `resources.<resource>` for a resource, or `apps.<app>` for an app across every environment |
| `purpose` | `purposes.<purpose>`: its plain values for an app, its `<kind>` block for a resource |
| `environment` | `environments.<environment>.apps.<app>` for an app; `environments.<environment>.resources.<resource>` then `.provisions.<provision>` for a resource (the more specific wins) |

Every resolved value carries its layer, the key path it was read from, and the file that wrote
it, so a generated file can say where each number came from.

```ts
import { loadSettings, resolveResource, resolveGeneratedStore } from "@metaobjectsdev/sdk";

const settings = await loadSettings(".metaobjects");
if (settings) {
  const db = resolveResource(settings, {
    kind: "rdb",
    target: "lab",
    environment: { name: "Production", purpose: "production" },
    provision: "shop-db",
    generatorDefaults: { product: "postgres", version: "18" },
  });
  db.values.get("backupDays"); // { value: 14, layer: "environment", path: [...], file: ".../settings.json" }
  resolveGeneratedStore(settings, "lab")?.name; // "vault"
}
```

`resolveDefaultStore(settings)` returns the store `secrets.default` names, or undefined.
`resolveSnapshotStore(settings)` returns the one that keeps the snapshot server's token:
`snapshotServer.store`, else `secrets.default`.

The resolver is told the target by name. Which target a location means is decided by the
`placement` rules; the delivery pack's settings rules check that every location has exactly one
(see "Checked against the model" below).

## What production accepts

An app may set `digest`, the exact image it runs (`sha256:…`), beside or instead of `tag`. Two rules for
production are off until set: `requireReleaseTag` refuses a build or deployment of a commit no tag names, and
`requireImageDigest` makes an image named by a tag alone an error instead of advice. Set them for every app under
`purposes.production`, or for one under `environments.<environment>.apps.<app>`. A build with uncommitted
changes never goes to production, and there is no setting for that. See
[the record of what is deployed](../../packs/delivery/README.md#the-record-of-what-is-deployed).

## Railway

A target whose platform's `emitter` is `railway-ts` names its Railway `project`, and may name a
`region` and a `partial`. An app there may set `service`, `source` (`repo` or `upload`), `githubRepo`,
`branch`, `checkSuites`, `tag`, `digest` and `replicas`. See [packs/railway/README.md](../../packs/railway/README.md#settings).

## Secret stores and the config pack

Where a secret lives is a setting, never a model node (ADR-0070, call 13): one model's secrets
may sit in one store in one estate and in four in another. A store is `{ "product": ... }` plus
the product's own names for the place, as strings. The config pack's generators read them:

```json
"secrets": {
  "stores": {
    "dev":        { "product": "infisical", "project": "acme-app" },
    "production": { "product": "infisical", "project": "acme-app-prod", "env": "prod" }
  },
  "default": "dev"
}
```

`keysAxiTomlFile()` writes one `[environments.<env>]` table per `infisical` store, keyed by the
store's `env` (absent: the store's name), with its `project` as the scope; `secrets.default`, when
set to an `infisical` store, gives the top-level `scope` and `default_environment`; they are left out otherwise.
`keyManifestFile()` lists every store. These names are Infisical's, not the model's: an `env` is
an Infisical environment slug and is not checked against the model's environments. See
[packs/config/README.md](../../packs/config/README.md).

**How the deploy scripts read a store.** A generated script reads each key from the environment variable of its name,
whatever the store's `product` is: run it through the store's own command, or export the variables
([secrets](deployments.md#secrets)). A store may say otherwise with `reader`:

| `reader` | The scripts read a key |
|---|---|
| absent, or `"environment"` | from the environment variable of the key's name |
| `"keys-axi"` | with the `keys-axi` tool, from the store's `project` and `env`; the `product` must be `infisical` |
| `"file"` | from the private file at the store's `path` on the machine that runs the script; the `product` must be `env-file`. A file others can read is refused |

Stores that one set of scripts reads must have the same `reader`; `"environment"` and `"file"` go together. With the environment, two of them cannot hold a key
of the same name in one environment. Railway's sealed variables (`"product": "railway-sealed-variables"`) are not read
by a script: Railway keeps them.

**How an app reads a store.** `"loadKeys": true` on an app (under `apps`, `environments.<environment>.apps` or
`purposes.<purpose>`) makes it get its own keys when it starts, or, on a platform that holds the keys itself, checks that they are there.
An `infisical` store may have a `url`, for an Infisical of your own or a relay; an `env-file` store has the `path` of a private file on the
machine the app runs on. See [an app that gets its own keys](deployments.md#an-app-that-gets-its-own-keys).

## Errors

| Code | When |
|---|---|
| `ERR_SETTINGS_INVALID` | A file is not JSON, has a key the format does not know, a purpose outside the four, or a nested value where a plain one belongs; or the merged settings miss a required key |
| `ERR_SETTINGS_EXTENDS_NOT_FOUND` | `extends` names a file or package that cannot be found |
| `ERR_SETTINGS_EXTENDS_CYCLE` | Settings files extend each other in a cycle |
| `ERR_SETTINGS_UNKNOWN_PLATFORM` | A target, a `resourceDefaults` key or a `secrets.generated` key names a platform `platforms` does not declare |
| `ERR_SETTINGS_UNKNOWN_STORE` | `secrets.generated`, `secrets.targets`, `secrets.adopted`, an environment's `secrets.adopted`, `secrets.default` or `snapshotServer.store` names a store `secrets.stores` does not declare (an exact name: case counts) |
| `ERR_SETTINGS_UNKNOWN_TARGET` | `secrets.targets` or a `placement` rule names, or a resolver is asked for, a target `targets` does not declare |

These are settings errors, raised by the TypeScript reader, and not loader codes. `meta verify`
reports one as an error of its model-rules gate.

## Checked against the model

Checks that read the model and the settings together are `meta verify` model rules. `meta verify`
loads the settings when some provider registers a model rule and passes them to every rule as
`context.settings`. The delivery pack's `settings` rule is the first: a settings key that names
nothing in the model (`ERR_SETTING_NAMES_NOTHING`), a location with no target or with two
(`ERR_LOCATION_UNPLACED`, `ERR_PLACEMENT_AMBIGUOUS`), two regions on one target
(`ERR_REGIONS_SHARE_TARGET`), a target outside its jurisdiction
(`ERR_TARGET_OUTSIDE_JURISDICTION`), a product that is unset, cannot do what a provision asks or
does not speak a pinned protocol (`ERR_PRODUCT_UNSET`, `ERR_PRODUCT_CANNOT`,
`ERR_PRODUCT_PROTOCOL_MISMATCH`), a secret's plain value written in the settings file instead of a
secret-store key reference (`ERR_SECRET_VALUE_IN_SETTINGS`), a setting value failing its field's
type or validators or a volume's `mountPath` that cannot be used (`ERR_SETTING_INVALID_VALUE`), apps
that share a volume placed on two targets that each keep a disk of their own (`ERR_VOLUME_SPLIT`), a `@required` setting with no `@default` missing
a value in an environment where its app is deployed (`ERR_SETTING_REQUIRED`), a missing secret store
(`ERR_SECRET_STORE_UNSET`), and any key that no installed generator reads (`WARN_SETTING_UNREAD`,
naming the settings file, the key and the nearest known key; each pack declares the keys it reads
on its generator). Its README (`packs/delivery/README.md`, "Settings rules") has the table.
