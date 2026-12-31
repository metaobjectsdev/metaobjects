# Independent packs

A directory here is an **independent pack**: vocabulary, generators and runtime for a capability
that is not part of core, built and versioned as if it were its own repository
([ADR-0069](../spec/decisions/ADR-0069-independent-packs.md)).

**To use one, install it from npm**, for example `npm install --save-dev @metaobjectsdev/pack-compose`. Generating
needs Node.js on the machine that generates, whatever language your app is written in. For the deployment packs,
follow [Generate a deployment](../docs/features/deployments.md). `railway`, `files` and `terraform-aws` are `preview`, the others `stable`
([Stability labels](../docs/features/stability-labels.md)). The rest of this page is
for people who work on a pack.

| Pack | What it declares | Requires | Ports |
|---|---|---|---|
| [`config`](config/README.md) | settings groups, `@secret` / `@envName` / `@phase`; `.env.example`, key manifest and `.keys-axi.toml` generators, the last two reading secret stores from `secrets.stores` in `.metaobjects/settings.json` | core | TypeScript |
| [`delivery`](delivery/README.md) | locations (jurisdiction, region, zone), `environment.stage`, `deployment.system` and `.app`, `provision.resource`, builds, runtime processes, value bindings for platform deployments | core | TypeScript |
| [`files`](files/README.md) | per-field file wire hints (`@fileKey`, `@fileFormat`, `@fileListFormat`); zero-dependency TypeScript `recordCodecFile()` generator for JSON, JSON Lines, and flat `key=value` files | core | TypeScript |
| [`railway`](railway/README.md) | no vocabulary; for each Railway project a target names, on a platform whose emitter is `railway-ts`: `railway.ts` (Railway Infrastructure as Code) with its databases, caches and the names contract's variables, secret sync, deploy, doctor and database provisioning scripts, an unexpressed-facts list and a deploy skill; a control script (start, stop, restart, status, logs; pause and resume name what Railway cannot hold; not tried on Railway) | `delivery`, `config` | TypeScript |
| [`compose`](compose/README.md) | no vocabulary; a Docker Compose project per environment, system and target whose platform's emitter is `compose`: PostgreSQL, Valkey and volumes, the apps with the names contract's variables, each process of an app as a service with its command, port, health check, stop time and restart rule, and a provisioning script setting up roles, users and passwords from the grants; a `compose.test.yaml` for a throwaway test environment; a control script (start, stop, restart, pause, resume, status, logs) | `delivery` | TypeScript |
| [`systemd`](systemd/README.md) | no vocabulary; for each target whose platform's emitter is `systemd`, unit files and timers for its services and jobs and a deploy script per app (release directories, migration, symlink swap, health check, rollback), on a server's system units or a workstation's user units; a `provision.sh` and backup timer per resource kept there (a PostgreSQL database in the host's cluster, a SQLite file, a volume); a control script (start, stop, restart, pause, resume, status, logs) | `delivery` | TypeScript |
| [`cloudflare`](cloudflare/README.md) | no vocabulary; for each Cloudflare account a target names, on a platform whose emitter is `wrangler`: a `wrangler.jsonc` per Worker with its D1, KV, R2 and queue bindings from the grants and the names contract's variables, Pages projects for static clients, token-scoped deploy, secret sync and doctor scripts, an unexpressed-facts list and a deploy skill; a control script (status, logs, and pause and resume of queue delivery; not tried on Cloudflare) | `delivery`, `config` | TypeScript |
| [`terraform-aws`](terraform-aws/README.md) | no vocabulary; for each target whose platform's emitter is `terraform`, a Terraform stack per environment and system on AWS: lookups of the network, load balancer, state bucket and deploy role, and the Aurora clusters, S3 buckets and SQS queues the system's apps share; an unexpressed-facts list. No services, jobs or roles yet; never run on a real AWS account; not on npm | `delivery` | TypeScript |

An independent pack is not in the default bundle. A project opts in by naming its provider. It is
never in `fixtures/registry-conformance/expected-registry.json` and never moves
`metamodelVersion`. It has its own version, its own changelog, and its own list of the ports that
carry it. The bundled packs (`db`, `rules`, `reporting`, `requirements` and the others) are a
different kind: they ship inside each port's core package and do not live here.

## The one rule

A pack may depend on core and on other packs. **Core never depends on a pack.** Nothing outside
this directory names a pack package or a path in it, except the root workspace glob
`packs/*/typescript`. `scripts/check-pack-boundary.ts` (the `gates` lane) fails the build
otherwise.

## Layout

```
packs/<name>/
  pack.json             the manifest (below)
  CHANGELOG.md          this pack's changelog; pack work never writes the root CHANGELOG.md
  README.md
  metamodel/*.json      the vocabulary definition, in the spec/metamodel/ format
  fixtures/
    expected-vocabulary.json   the rows this pack adds to the default bundle (generated)
    conformance/<scenario>/    load fixtures, in the shared format; providers.json names the pack
    ERROR-CODES.json           only if the pack defines error codes of its own
  typescript/           @metaobjectsdev/pack-<name>, a member of the root Bun workspace
    package.json        peer @metaobjectsdev/metadata in the core range, and as a dev
                        dependency workspace:*, a "typecheck" script, public npm fields
    src/index.ts        exports `provider`, whose id is pack.json's id
    conformance-expected-failures.json   optional: the TypeScript port's known gaps
  java/ kotlin/ python/ csharp/ rust/   only for the ports pack.json lists
```

## `pack.json`

```json
{
  "id": "metaobjects-<name>",
  "version": "0.1.0",
  "stability": "preview",
  "requires": { "metamodel": ">=1.3 <2", "packs": {} },
  "ports": {
    "typescript": { "package": "@metaobjectsdev/pack-<name>", "core": ">=1.4.0 <2.0.0", "publish": true }
  }
}
```

| Field | Rule |
|---|---|
| `id` | `metaobjects-<name>`, the provider id |
| `version` | `X.Y.Z`; one number for every port; every pack starts at `0.1.0` |
| `stability` | `experimental`, `preview` or `stable` (`docs/features/stability-labels.md`); a pack starts `preview` |
| `requires.metamodel` | the metadata contract the vocabulary is written against, with an upper bound |
| `requires.packs` | `{ "<pack id>": "<range>" }` for packs in this directory, each range bounded |
| `ports.<port>.package` | npm `@metaobjectsdev/pack-<name>`, Maven `com.metaobjects.packs:<name>` (Kotlin `com.metaobjects.packs:<name>-<suffix>`), PyPI `metaobjects-pack-<name>`, NuGet `MetaObjects.Packs.<Name>`, Cargo `metaobjects-pack-<name>` |
| `ports.<port>.core` | the core range that port's native manifest states (npm peer range, NuGet `[1.3.0,2.0.0)`, PyPI `>=1.3,<2`, ...) |
| `ports.<port>.publish` | `true` for a pack released on that port's registry ([Releasing a pack](../docs/RELEASING.md#releasing-a-pack)); `false` for one that is not ready, whose npm package is then `private` |

`scripts/check-pack-manifests.ts` (the `gates` lane) checks every field and checks that each
native manifest agrees with it.

## Checks

```
bun scripts/pack-vocabulary.ts <name> --write   # regenerate fixtures/expected-vocabulary.json
bun scripts/pack-vocabulary.ts <name>           # the pin is current and the pack leaves core alone
bun scripts/pack-conformance.ts <name>          # run fixtures/conformance/ through the TypeScript port
scripts/ci-local.sh --only packs                # all of the above, plus typecheck and the pack's tests
```

"Leaves core alone" means that composing the pack onto the default bundle changes no row of the
bundle's own registry manifest. A pack may add types, optional attributes and child rules on
bundle types (ADR-0050), and common attributes. It may change nothing the bundle declares.

The `packs` lane blocks for a change to a pack's own files. On a core change it runs as a
canary: a pack the change breaks is reported as a named SKIP and fixed in the pack's own pull
request.

## The port rule

A port either carries the pack's provider and passes its whole corpus, or does not carry it, in
which case a model that uses the pack fails there with an error naming what it does not know.
Bundled vocabulary keeps the stricter rule (every port registers it).
