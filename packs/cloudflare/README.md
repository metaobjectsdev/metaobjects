# cloudflare pack

Cloudflare as a deployment platform. For every app placed on a target whose platform's `emitter`
setting is `wrangler`, the pack writes a Worker's `wrangler.jsonc` or a Pages project's deploy, the
scripts that deploy it, and the list of what those files cannot hold. It reads the same model and
settings as the [`railway`](../railway/README.md), [`compose`](../compose/README.md) and
[`systemd`](../systemd/README.md) packs, and registers no vocabulary of its own.
TypeScript only ([ADR-0069](../../spec/decisions/ADR-0069-independent-packs.md)).

**Install.** `npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/pack-config @metaobjectsdev/pack-delivery @metaobjectsdev/pack-cloudflare`. Generating needs
Node.js, whatever language your app is written in; what it writes does not. Start with
[Generate a deployment](../../docs/features/deployments.md), a complete example.

The generator writes files and stops: MetaObjects never talks to Cloudflare or to a key store. The
scripts do, with `wrangler`, when someone runs them. They read each secret from the environment variable of its
name, so any key store works through its own command
([secrets](../../docs/features/deployments.md#secrets)).

**Coming from `deployment.worker`, `deployment.pages` or `cloudflare.*`?** The steps are in
[CHANGELOG.md](CHANGELOG.md#moving-off-deploymentworker-deploymentpages-and-cloudflare).

```ts
import { defineConfig } from "@metaobjectsdev/cli";
import { provider as configProvider } from "@metaobjectsdev/pack-config";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { provider as cloudflareProvider, cloudflareFiles } from "@metaobjectsdev/pack-cloudflare";

export default defineConfig({
  providers: [deliveryProvider, configProvider, cloudflareProvider],
  targets: { root: { outDir: "." } },
  generators: [cloudflareFiles({ target: "root" })],
});
```

```jsonc
// .metaobjects/settings.json
{
  "targets": {
    "edge": { "platform": "cloudflare", "country": "NL", "accountId": "0123456789abcdef0123456789abcdef",
              "token": "SHOP_DEPLOY_TOKEN", "tokenStore": "deploy" }
  },
  "placement": [{ "target": "edge" }],
  "platforms": { "cloudflare": { "emitter": "wrangler" } },
  "resourceDefaults": { "cloudflare": { "rdb": { "product": "cloudflare-d1", "migrationsDir": "migrations" },
                                         "keyValue": { "product": "cloudflare-kv" } } },
  "environments": { "Production": {
    "apps": { "acme::Shop.api": { "main": "src/index.ts", "compatibilityDate": "2026-07-01",
                                  "compatibilityFlags": "nodejs_compat" } },
    "resources": { "acme::Shop.db": { "databaseName": "shop", "databaseId": "…" },
                   "acme::Shop.cache": { "namespaceId": "…" } },
    "hosts": { "acme::Shop.api": "api.shop.example" },
    "variables": { "acme::Shop.api": { "LOG_LEVEL": "info", "MAIL_KEY": { "key": "SHOP_MAIL_KEY" } } }
  } },
  "secrets": {
    "stores": { "deploy": { "product": "infisical", "project": "shop-deploy", "env": "prod" },
                "vault": { "product": "infisical", "project": "shop", "env": "prod" } },
    "adopted": "vault"
  }
}
```

Give the files a target whose `outDir` is the repository root: `deploy/` and `.claude/skills/` belong
there. `cloudflareFiles({ dir })` puts the tree in a subdirectory.

## Settings

| Setting | Means |
|---|---|
| target `accountId` | The Cloudflare account's id, 32 hex digits. Required |
| target `token`, `tokenStore` | The key the narrow deploy token is kept under, and the store that keeps it (else `secrets.default`). The scripts read it from the environment variable of that name, or with `keys-axi` where the store says `"reader": "keys-axi"`, or from a private file on your machine with `"reader": "file"` on an `env-file` store |
| app `product` | `workers` or `pages`. Absent: `pages` for an `app.client` with no `runtime.process`, else `workers` |
| app `name` | The Worker's or Pages project's name. Absent: `<system>-<app>`, with `-<environment>` outside production |
| app `main`, `compatibilityDate`, `compatibilityFlags`, `workersDev` | A Worker's `main`, `compatibility_date`, `compatibility_flags`, `workers_dev`. A Worker needs a compatibility date, and a `main` unless it only serves files |
| app `assetsBinding`, `notFound`, `workerFirst` | A Worker's `assets.binding`, `.not_found_handling` (`single-page-application`, `404-page`, `none`) and `.run_worker_first` (`true`, or route patterns separated by spaces) |
| app `branch` | A Pages project's branch for this environment. Its production branch serves the `production` environment and any other branch `preview` |
| app `loadKeys` | `true`: `deploy.sh` checks that every key the app needs is among its secrets on Cloudflare, and deploys nothing when one is not, naming it. A Worker has no start command that could check. `sync-secrets.sh` puts the keys there, and says which optional ones it left out. [How it works](../../docs/features/deployments.md#an-app-that-gets-its-own-keys) |
| app `requireReleaseTag` | For production, `deploy.sh` also refuses a commit no tag names: [what production refuses](../delivery/README.md#what-production-refuses) |
| `resourceDefaults.cloudflare.<kind>.product` | `cloudflare-d1` (`rdb`), `cloudflare-kv` (`keyValue`), `cloudflare-r2` (`objectStore`), `cloudflare-queues` (`queue`). Any other product is not bound |
| resource `name`, `provision` | The resource's physical name (`name`, taking precedence over `databaseName`/`bucket`/`queue`) and `"create"` (default) or `"existing"` (`provision`). Existing D1 and KV bindings require `databaseId` / `namespaceId` so Wrangler binds the existing resource instead of creating one; existing resources are not created, backed up or removed |
| resource `backupSchedule`, `backupDays` | Shared backup settings; Wrangler has no place for them, so they are noted in `unexpressed.md` |
| app `consumerGroup` | Overrides the derived `<system>.<app>` consumer group name |
| resource/provision `databaseName`, `databaseId`, `migrationsDir` | A D1 database's name (alias for `name`), id and migration directory |
| resource/provision `namespaceId`, `bucket`, `queue` | A KV namespace's id, an R2 bucket's name (alias for `name`), a queue's name (alias for `name`). A name absent is the model default |

The rest is the shared settings format ([docs/features/settings.md](../../docs/features/settings.md)):
`apps` gives cross-environment app settings, `environments.<Env>.resources` gives per-environment
resource settings, `hosts` gives the public names, `paths` lists route paths (noted in `unexpressed.md`),
`variables` an app's own variables, `addresses` the APIs outside the model, `credentials` a declared
credential's key, `secrets` the stores. `cloudflareFiles()` declares the settings keys this pack
reads (`CLOUDFLARE_SETTINGS_KEYS`) so `meta verify` reports any unread key.

## One source for each fact

| Fact | From |
|---|---|
| What runs on each target | the delivery pack's placement |
| Every variable and key name | the names contract and the settings' `variables` (`appVariables`). An app gets the same names here as under Railway, Compose and systemd: `names.json` is byte-identical |
| Which Worker binds which resource | the grants of the app's `@runsAs` role (`readWrite`, `publish`, …), the resource kept in a Cloudflare product |
| What starts a job | `app.job @schedule` (`readCron`; Cloudflare Cron Triggers run in UTC only, so any `@timeZone` other than `UTC` is refused with `ERR_CLOUDFLARE_SCHEDULE`), `@onMessages` (`queues.consumers`), and `@onFiles` / `@onEvents` (listed in `unexpressed.md`). A grant never starts an app: an `app.job` with `grant.queue consume` and no `@onMessages`, or a non-job app (such as `app.service`) whose role holds `grant.queue consume`, is refused (`ERR_CLOUDFLARE_TRIGGER`) naming the app, the queue and the `onMessages` line to add |
| The build | the model's `build.*` (`readBuild`) |
| The store each key is read from | the settings' secret stores, and a declared credential's own |
| An API's address | the settings' `hosts` for an app of the model, `addresses` for one outside it |

## What is written

```
deploy/<platform>/
├── unexpressed.md                what the files cannot hold, per Worker, Pages project and environment
└── <system>-<app>/
    ├── wrangler.jsonc            a Worker's configuration, one env block per other environment
    ├── wrangler.sh               wrangler as the narrow deploy token, the global-key variables unset
    ├── deploy.sh                 bash deploy.sh <environment>
    ├── sync-secrets.sh           copies each secret from the environment, or its store, to Cloudflare
    ├── control.sh                status, logs, pause and resume; not tried on Cloudflare
    ├── rollback.sh               goes back to a release Cloudflare still keeps; not tried on Cloudflare
    └── doctor.sh                 keys, secrets, the configuration and the hosts, by name only
.claude/skills/<platform>-<system>-<app>/SKILL.md   how an agent deploys with them
```

A Pages project has no `wrangler.jsonc`: `wrangler pages deploy` takes the directory, the project and
the branch as arguments. `sync-secrets.sh` is written when an app reads a secret.

| Model or settings | `wrangler.jsonc` ([configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)) |
|---|---|
| app `name`, target `accountId`, `main`, `compatibilityDate`, `compatibilityFlags`, `workersDev` | `name`, `account_id`, `main`, `compatibility_date`, `compatibility_flags`, `workers_dev` |
| `hosts` | `routes`, a [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) |
| the app's `build.static @directory`, `assetsBinding`, `notFound`, `workerFirst` | `assets.directory`, `.binding`, `.not_found_handling`, `.run_worker_first` ([static assets](https://developers.cloudflare.com/workers/static-assets/binding/)) |
| an `app.job` of the same system, in the same Worker | `triggers.crons` ([cron triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)), weekdays as names, since Cloudflare counts 1 as Sunday |
| the app's settings variables, an API's address, `RELEASE_PROJECT` / `_APP` / `_ENVIRONMENT` | `vars` |
| a secret variable, a declared credential | `secrets.required`, names only ([secrets](https://developers.cloudflare.com/workers/configuration/secrets/)) |
| a granted `resource.rdb` / `.keyValue` / `.objectStore` on a Cloudflare product | `d1_databases`, `kv_namespaces`, `r2_buckets` ([bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/)) |
| a granted `resource.queue` (`publish`), or an `app.job @onMessages` queue | `queues.producers`, `queues.consumers` ([queues](https://developers.cloudflare.com/queues/configuration/configure-queues/)) |

A binding's name is the names contract's base for the resource (`PHOTOS` for `Trips.photos`). Wrangler
does not inherit `vars`, `secrets` or any binding into an `env` block, so every env block is written
in full, empty keys included. Every fact carries a `//` comment naming the model node or setting it
came from. Paths are written relative to the file, and `$schema` points at the installed wrangler's
schema.

**Hand edits are kept.** A key the model does not hold (a rate limiting binding, `observability`,
`placement`, a service binding, a second custom domain) is added by hand to the block it applies to;
`meta gen` keeps it by its three-way merge, and `unexpressed.md` lists each with the step.

## Look

`bash control.sh <environment> status` says whether the Worker or Pages project is deployed and whether each of
its domains answers. `bash control.sh <environment> logs --follow` shows its log while it is written. Both only
read, through `wrangler.sh` ([deployments](https://developers.cloudflare.com/workers/wrangler/commands/workers/),
[tail](https://developers.cloudflare.com/workers/observability/logs/real-time-logs/)). Exit 0 means it is
deployed and healthy or the word worked, 1 that it is not, 2 wrong use or that Cloudflare cannot do it.

`bash control.sh <environment> pause` stops the delivery of each queue that only `@pausable` parts read, with
`wrangler queues pause-delivery`, and `resume` starts it again. Messages wait in the queue no longer than its
retention time. A Cron Trigger cannot be switched off without a deploy that removes it, and code that a request
calls cannot be paused. `pause` names each marked part it cannot hold: it exits 1 when it held something else, and
2 when it held nothing. wrangler does not show whether delivery is paused, so `status` says `unknown`: look in the
dashboard.

**None of these words has been tried on Cloudflare.** They follow its documentation and wrangler's source, and the
tests run them against a stand-in. That a deploy keeps a queue paused is not proven: `wrangler deploy` sends no
delivery setting.

`start`, `stop` and `restart` say that Cloudflare does this itself, and exit 2. Nothing there is a process:
Cloudflare runs the code when a request, a queue or a schedule calls it, for as long as it is deployed. A
Worker's cron job therefore keeps its schedule. `logs` without `--follow` exits 2 too, because `wrangler` shows
a log only while it is written.

## Go back a version

- `<version>` is also a commit, or the id Cloudflare gives it.
- `--list` shows the releases Cloudflare keeps, and which one runs.
- With neither, it changes nothing: it lists the releases to name one of, and exits 2.

```bash
bash rollback.sh <environment> <version>
bash rollback.sh <environment> --list
bash rollback.sh <environment>
```

**You name the release.** The other platforms' scripts can choose the last good release by themselves. Cloudflare keeps
no record of which release passed a health check, or of which one was left by an earlier rollback, so this script does
not guess.

It deploys the older release again with `wrangler`
([rollbacks](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)) and asks its
domains. Exit 0 means that the older release runs and its domains answer, 1 that it does not or that there is none, 2 wrong
use. For one Cloudflare no longer keeps, check out its commit and run `deploy.sh`.

- **A Pages project goes back in production only.** Cloudflare has no rollback for a preview branch: deploy the older
  commit there.
- **A Worker's version holds its secrets.** An older one has the values it had then, and Cloudflare changes no secret
  while it runs. So make the next deploy with `--no-secrets`, then run `sync-secrets.sh`.

**When an update changed a table.** A rollback changes code only: the database schema stays as the migration left it. So write each migration so that the
version before it still runs: add a column or a table in one release, and rename or drop the old one only in a later
release, once you will not go back past the one that stopped using it. If the older release
cannot use the database, deploy the newer one again. A D1 database can also go back to an earlier minute, which loses
what was written since; the generated skill has the commands.

**`rollback.sh` has not been tried on Cloudflare.** It follows Cloudflare's documentation and wrangler's source, and the
tests run it against a stand-in.

## Which release is running

As under systemd and Railway, a Worker has `RELEASE_PROJECT`, `RELEASE_APP` and `RELEASE_ENVIRONMENT`
in its `vars`. `deploy.sh` adds `RELEASE_VERSION`, `RELEASE_COMMIT`, `RELEASE_CREATED`,
`RELEASE_REPOSITORY`, `RELEASE_MODEL` and `RELEASE_DEPLOY_COMMIT`, as
[`deploy/stamp.sh`](../delivery/README.md#the-record-of-what-is-deployed) reads them from the checkout, with
`wrangler deploy --var`: naming them in the file would change it at every commit. It gives the version as the
deployment's `--tag` (the commit when the version is longer than the 100 bytes Cloudflare takes) and names it in
the `--message`. A Worker reads that tag from its `CF_VERSION_METADATA` binding
([version metadata](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/)). A Pages project
is told them all at build time (`deploy.sh` exports them for the build) and records the commit on the
deployment (`--commit-hash`); a Pages Function does not see them at runtime. No
`build-info.json` is written into uploaded files, since they are public.

When an app was deployed is in Cloudflare's deployment history; `RELEASE_CREATED` is the commit's time.

For production `deploy.sh` refuses a checkout with uncommitted changes, and no setting allows one.

The record has not been tried on Cloudflare: the tests read the generated files as text and run `deploy.sh`
with a stand-in `wrangler`, and contact no host.

## Sending the metadata snapshot

When the settings name a `snapshotServer`, `deploy.sh` ends by sending the
[metadata snapshot](../../docs/features/metadata-snapshot-format.md#sending-it-from-a-deploy-script)
to it. A failure there is a warning and never a failed deployment.

## Not expressed

`unexpressed.md` gives each of these with the manual step: a rate limiting binding, whose limit and
period the model has no word for; a second host name; another Wrangler key; a Pages project's git
connection; a port (a Worker answers through its fetch handler); a resource reached by binding, whose
names-contract address variables are not set; a resource kept in a product a Worker cannot bind; a
setting with no place; a secret whose store the scripts cannot read. Two more are Cloudflare settings
outside wrangler's file, read from what the model and settings already say:

| When | The manual step listed |
|---|---|
| An `app.service` without `@public` that the settings give a host name | A Cloudflare Access application for that host ([self-hosted applications](https://developers.cloudflare.com/cloudflare-one/applications/configure-apps/self-hosted-public-app/)), whose policy lets in only the roles holding a `grant.api` on an API it `@provides` (each named), and a check of the `Cf-Access-Jwt-Assertion` header in the code. With `workersDev` true, Access turned on for its workers.dev name too, or `workersDev` false |
| A Pages project with a host name in a production environment | Attach it as a custom domain of the project ([custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/)), with a CNAME to `<project>.pages.dev` first when the zone is on another account |
| A Pages project with a host name in a preview environment | A proxied CNAME to the branch's alias, `<branch>.<project>.pages.dev` ([preview deployments](https://developers.cloudflare.com/pages/configuration/preview-deployments/)): a custom domain attached to the project serves only its production branch |

**Not yet: a Worker that handles inbound email.** Whether an app receives email is a design fact, so
it needs vocabulary on the app, which the model does not have yet; settings are not its home. Until
then an email Worker's `email()` handler and its Email Routing rule are written and set by hand.

## No volumes

Cloudflare gives a Worker or a Pages project no disk that lasts, so an app whose role has a `grant.volume` is
refused (`ERR_CLOUDFLARE_VOLUME`), also when the settings mark the volume `provision: "existing"`. Keep the files
in a `resource.objectStore` (R2), or place the app on another target. A volume no app here uses is not refused.

## Refusals

Every case is listed at once.

| Code | When |
|---|---|
| `ERR_CLOUDFLARE_SETTING` | A target with no `accountId` of 32 hex digits, no `token`, or a token the scripts cannot read; one secret name in two stores of one environment; a Worker with no compatibility date, or no `main` and no files; asset settings and no `build.static`; a Pages project with no `branch` or no `build.static @directory`; a name Cloudflare refuses; a setting of the wrong type |
| `ERR_CLOUDFLARE_VOLUME` | An app whose role is granted a volume ([no volumes](#no-volumes)) |
| `ERR_CLOUDFLARE_SCHEDULE` | A schedule Cloudflare's cron cannot keep |
| `ERR_CLOUDFLARE_NAME_CLASH` | One app on two targets in an environment, two apps or two environments that would be one Worker or Pages project, two binding or variable names that collide, or a job folded into a Worker that reads a variable with another value than its service |

The names contract's `ERR_NAMES_CLASH` and the settings rules of the delivery pack reach the
generator unchanged.

## Tests

`bun test` in `typescript/` holds three golden trees to the generator: [`gatehouse`](fixtures/gatehouse/)
(a Worker that is not public but has a host name, so it needs an Access application, and a Pages
project with a custom domain in production and a host name on its preview branch), [`quizbowl`](fixtures/quizbowl/)
(a Worker with static assets, D1 and KV in two environments) and [`waypost`](fixtures/waypost/) (a
Worker with R2, a queue it both publishes and consumes, a cron job and an API credential, and two
Pages projects). It validates each `wrangler.jsonc` against Wrangler 4.168.0's schema, runs `bash -n`
and ShellCheck on every script, runs the scripts with secrets from the environment and from `keys-axi`, against stand-ins for `npx`, `keys-axi`, `npm` and
`curl` (also with a snapshot server that answers and one that is down), checks that waypost's `names.json` is byte-identical under its Cloudflare and Compose settings,
and that each retired type is refused with its replacement named. Nothing in the tests reaches
Cloudflare.
