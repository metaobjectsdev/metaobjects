# The metadata snapshot format (version 1)

A metadata snapshot is one JSON file that carries an application's metadata to a server that reads
snapshots. The server needs nothing else: not the application's repository, its code or its
providers.

- **Schema:** [`spec/metadata-snapshot.schema.json`](../../spec/metadata-snapshot.schema.json)
- **Sample:** [`spec/metadata-snapshot.sample.json`](../../spec/metadata-snapshot.sample.json)
- **Why it is shaped this way:** [ADR-0071](../../spec/decisions/ADR-0071-metadata-snapshots.md)

This is not the [database schema snapshot](schema-snapshot-format.md), which describes tables.

`meta metadata-snapshot` [writes the file](#writing-a-snapshot). No `meta` command sends it: a
generated deploy script or [one `curl` command](#sending-a-snapshot) does.

## The four parts

| Part | Required | What it holds |
|---|---|---|
| `header` | yes | Who sent it, the versions needed to read it, the model's hash |
| `model` | yes | The metadata |
| `vocabulary` | yes | The definition of every type the sender's build knows |
| `facts` | yes, may be `{}` | Named blocks of facts that are not metadata |

No other top-level key is allowed.

### `header`

| Key | Required | Meaning |
|---|---|---|
| `formatVersion` | yes | The version of this format: `1` |
| `metamodelVersion` | yes | The metamodel version of the sender's build, equal to `vocabulary.metamodelVersion` |
| `organization` | yes | Who runs the application |
| `application` | yes | Which application this is, unique within the organization |
| `createdAt` | yes | When the file was written, in UTC |
| `modelHash` | yes | A hash of the `model` part (below) |
| `environment` | no | Which deployment sent it: the full name of a declared environment, such as `quillhaven::estate::Staging`, or the name the sender gave when the project declares none. Absent when the file was made from a repository |
| `build` | no | The sender's identifier for the build |

The header is closed. Anything else a sender wants to say goes in `facts`.

**The hash.** `sha256-` and the hex SHA-256 of the model in canonical form, as UTF-8: what
`meta export` writes, which is JSON with two-space indentation, keys in the order they stand in the
file, and one newline at the end. In JavaScript:

```ts
const text = `${JSON.stringify(snapshot.model, null, 2)}\n`;
const hash = `sha256-${createHash("sha256").update(text).digest("hex")}`;
```

Two snapshots with the same hash carry the same model. The hash shows whether a model changed. It is
not a signature and does not prove who sent the file.

### `model`

One `metadata.root` node in canonical form ([wire format](../../spec/wire-format.md)), with every
source file merged and every reference written in full.

### `vocabulary`

The registry manifest of the build that loaded the model: each type, subtype and attribute with its
description, value type, allowed values and permitted children. It includes the types a company
registers through [its own provider](extending-with-providers.md). It carries the whole vocabulary
and not only the types the model uses, so a reader can also explain what the model could say.

### `facts`

An object of named blocks. Every block has the same two keys:

```json
"runtime": { "version": 1, "data": { "purpose": "production", "region": "eu-west" } }
```

`version` belongs to the block, so one block can change without a new format version. These names
are part of the format. All are optional, and so is every key marked "may have":

| Block | `data` in version 1 |
|---|---|
| `build` | May have `commit`, `version`, `builtAt`, and `tools` (the version of MetaObjects and of each generator package) |
| `runtime` | Facts about the deployment in `header.environment`: may have `purposeDeclared`, `purpose`, `lifespan`, `owner`, `region`, `publicAddress`, `deployPack` |
| `environments` | Every environment the project declares, by its full name, deployed to or not: each may have `purpose`, `lifespan`, `owner` |
| `sources` | Which file each declaration came from, and the packages the project publishes: `files`, and may have `repository`, `project` and `publishes`. See [below](#where-each-declaration-came-from) |
| `dependencies` | The project's `.metaobjects/deps.lock.json`. The path of a dependency found by path is written by [the same rule](#the-path-of-a-dependency) as a source file's |
| `checks` | What `meta verify --format json` printed. A check with `"ran": false` was not run, which is not a pass |
| `tenancy` | The project's [tenant scoping](tenancy.md): `tenant`, `shared`, `ownedBy` and `sharedDefaults`. Absent when the project sets none |
| `appendOnly` | The project's [append-only objects](audit.md#append-only-objects), by full name in `objects`. Absent when the project lists none |
| `nodes` | Facts about single nodes, by [node id](docs-view.md): may have `address` and `generatedFiles` |

**What an environment says.** These keys come from the `environment.stage` the project declares, and
mean the same in both blocks:

| Key | Meaning |
|---|---|
| `purpose` | production, staging, test or development |
| `lifespan` | `standing` (one long-lived copy) or `ephemeral` (made and thrown away, one per branch or pull request) |
| `owner` | The full name of the organization, or the unit of one, that operates it. Never a contact detail |

`purposeDeclared` is `false` when the project declares no such environment. There is then no
`purpose`: do not work one out from the name. When it is `true`, `purpose` is there. A sender that
leaves `purposeDeclared` out has not said either way.

### Where each declaration came from

A model that uses a shared file looks the same as one that happens to have a thing of the same name.
The `sources` block lets a tool that reads the snapshots of many applications tell the two apart.

```json
"sources": { "version": 1, "data": {
  "repository": "acme/shop",
  "project": "apps/billing",
  "files": [
    { "path": "metaobjects/meta.billing.json", "from": "project",
      "hash": "sha256-…", "names": ["acme::billing::Invoice"] },
    { "path": "shared/meta.common.json", "from": "repository",
      "hash": "sha256-…", "names": ["acme::common::Customer"] }
  ],
  "publishes": {
    "acme-billing": { "version": "1.1.0", "metamodelVersion": "1.4",
      "artifact": "acme-billing.metaobjects.json", "integrity": "sha256-…",
      "packages": ["acme::billing"], "nodes": ["acme::billing::Invoice"] }
  }
} }
```

| Key | Meaning |
|---|---|
| `repository` | What the sender calls its repository, from `--repository`. Absent without the flag: the command does not read git's settings. Never without `project` |
| `project` | The project's folder, from the top of the repository; `.` when it is the top. Absent when the top is not known |
| `files` | Every metadata file of the project, sorted by path. A file of a [metadata dependency](metadata-dependencies.md) is not listed, because the `dependencies` block names it, and nor is a file of a [library](libraries.md) |
| `path`, `from` | Where the file is, always with `/`. The table below says how |
| `hash` | `sha256-` and the hex SHA-256 of the file's bytes, with each CRLF line end read as LF, because git may check a file out with either |
| `names` | The full names of the top-level nodes the file declares or changes, sorted. An overlay's file has the name of what it changes. Empty when the file declares nothing |
| `publishes` | The metadata packages the project publishes, by name, with the fields a lock file entry has except `resolvedFrom`: what `meta gen` would write now for each `sharedModelFile()` in `metaobjects.config.ts`. Absent when the command found none |

| `from` | The file is | `path` |
|---|---|---|
| `project` | in the project's folder | from that folder |
| `repository` | elsewhere in the repository | from the top of the repository |
| `outside` | anywhere else | the file's name, and nothing more |

A link is followed first, so a linked folder counts as the place it leads to. The top of the
repository is the nearest folder above the project that holds `.git`, or the one
`--repository-root` names. Without either, a file outside the project is `outside`. The same project
checked out in two places gives the same block.

**Reading the block:**

- **A top-level node that no file and no dependency names came from a library.** `files` is
  complete: a file that declares nothing is listed too.
- **A block without `publishes` does not prove that the project publishes nothing.** It says only
  that the command found nothing.

**Writing the block with another tool.** These rules make its block equal to the command's:

- **The project's folder** is the one that holds `.metaobjects/config.json`.
- **`names` counts a change to any part of a node**, such as one attribute of one field. A file that
  repeats a declaration word for word has its name too. A part inherited through `extends` does not
  count: it belongs to the node that declares it.
- **A top that holds home folders is not used** for a project or a file inside one of them, because
  the path would show the user's name. The root of the file system is never a top.
- **The order of `files` has no meaning.** Sort by `path`; two files outside the project can have the
  same one, and a reader must not depend on which comes first.

**A path outside the project shows the names of other folders.** With `repository`, a reader sees
the names of the folders between the top of your repository and the file, and `project` shows those
above your project. If such a name must stay private, do not send the snapshot to that reader. A
full local path, a home folder and a user name are never written.

**What the block cannot prove:**

- **That two files are the same file.** The same hash means the same text. Two repositories can each
  hold a copy, and only `repository` with `path` says that it is one file.
- **That a changed copy was once a copy.** A file copied to another repository and then changed has
  another hash and another place.
- **That two repositories are one.** `repository` is what the sender typed. Two repositories given
  the same name look like one.
- **That a published package was published.** `publishes` is what this source would give, not what a
  registry holds. A package that the build tool of another language publishes is not listed.

#### The path of a dependency

A dependency found by path has a `resolvedFrom` with a `path` in the lock file, exactly as somebody
typed it. The snapshot writes that path by the rule above and adds the `from`:
`{ "path": "libs/common", "from": "repository" }`, or for a folder outside the repository its last
name only. The rest of the lock file is unchanged. A snapshot from before the `sources` block has the
path as it was typed, and no `from`.

**A block of your own** has a dot in its name and starts with your own prefix, such as
`quillhaven.support`. A name without a dot is reserved for this format.

**A reader keeps a block it does not know**, and a later version of one it does: it stores it and
passes it on unchanged, and does not refuse the file. The schema accepts both.

**Is it a fact or metadata?** If people should write it down, review it and keep it with the model,
it is metadata: register an attribute for it, or use an `attr.properties` bag. If it is only true
of one build or one deployment, it is a fact.

## What is never sent

- **Data rows.** The file describes tables and never their contents.
- **Secret values.** The model may name a setting or a secret. The value is never in the file.
- **Code.** Not the application's source, not generated files (their paths may be listed) and not
  the code of a provider.
- **Where the files are on your machine.** [A path](#where-each-declaration-came-from) starts at the
  project or its repository, never at a root or a home folder.

`meta metadata-snapshot` refuses to write the file when a `@secret` field has its value written in
the model, as a `@default` or as a literal in `@dbDefault` (a quoted string or number, with or without a
cast, or an expression made only of literals and operators), and names the field. A `@dbDefault` the
database computes, such as `gen_random_uuid()`, is accepted.

The schema cannot check this for you in two places. Other text you write in metadata, such as the
`@default` of a field not marked `@secret` or a description, is part of the model and travels with
it, so never write a secret there. And a block of your own holds whatever you put in it: the same rules apply.

## Writing a snapshot

```bash
meta metadata-snapshot --out snapshot.json
```

The command loads the project as `meta export` does, with the providers `metaobjects.config.ts`
lists, and refuses a model that has errors. It loads in strict mode, because the reader does: an
attribute no provider declares is an error here, where `meta export` accepts it. Without `--out` the
file goes to standard output. It sends nothing.

| Flag | What it sets |
|---|---|
| `--application <name>` | `header.application`. Default: the name of the one system the project itself declares |
| `--organization <name>` | `header.organization`. Default: the organization that owns that system. An owner nested in an organization gives the outermost one |
| `--environment <name>` | `header.environment` and the `runtime` block. See [below](#naming-the-environment) |
| `--repository <name>` | `repository` in the `sources` block. A name such as `acme/shop`: an address, or a value that looks like a token, is refused. So is any name when the top of the repository is not known: add `--repository-root` |
| `--repository-root <dir>` | The top of the repository, where there is no `.git` to find it by |
| `--build <id>` | `header.build` |
| `--commit <sha>`, `--build-version <v>`, `--built-at <time>` | `commit`, `version` and `builtAt` in the `build` block |
| `--checks <file>` | The `checks` block, from a saved result of `meta verify --format json` |

**A project with a `metaobjects.config.ts` must be able to load it where the snapshot is written**,
even when it publishes nothing: install its packages first. The command exits 1 when the file does not
load, or when a package it publishes cannot be made.

For the application and the organization the command line wins over the model. When the model does not give a name, or gives
more than one, the command fails and names the flag to pass.

Six blocks need no flag: `build` always holds the version of the command in `tools`, `sources` is
always there, `dependencies` is there when the project has a `.metaobjects/deps.lock.json`,
`environments` when the project declares any, and `tenancy` and `appendOnly` when
`.metaobjects/config.json` sets them. The command writes no `nodes`, and no `region`, `publicAddress` or `deployPack`: it reads a repository, not a deployment.

### Naming the environment

```bash
meta metadata-snapshot --environment Staging --out snapshot.json
```

The name is that of an `environment.stage`: the short one a deploy script knows (`Staging`) or the
full one (`quillhaven::estate::Staging`). Capitals count. The file holds the full name, and the
purpose, lifespan and owner the project declares for it. A `lifespan` nobody wrote is `standing`,
the default of the vocabulary.

- **The name matches none of the declared environments:** the command fails and lists them. It also
  fails when a short name matches more than one.
- **The project declares no environment:** the name is taken as given, and `runtime` is
  `{ "purposeDeclared": false }`.
- **No `--environment`:** the file is about the repository. It has no `header.environment` and no
  `runtime`, and it still lists the declared environments, because what a project declares is true
  before anything is deployed.

Declared means in the loaded model, so an environment from a
[metadata dependency](metadata-dependencies.md) counts. `environment.stage` is not core vocabulary: a
project that declares one lists the delivery pack's provider in `metaobjects.config.ts`.

**The checks are yours to run.** The command never runs `meta verify`, and does not know whether the
saved result is of the same model:

```bash
meta verify --format json > checks.json
meta metadata-snapshot --checks checks.json --out snapshot.json
```

**No setting value is in the file.** The command does not read `.metaobjects/settings.json`. The
output of `meta verify` can quote one, so the command replaces these texts of a `--checks` file with
a line that says so, and prints how many: the `message` of a `modelRules` row, the `error` of an
`errors` row, each `help` line that quotes such an `error`, each of `schemaDrift.findings`, and the
`reason` of a `uuidValues` row. It empties the `samples` of a `uuidValues` row, which are stored data.
Every result, code, path and count stays.

## Sending a snapshot

A server that reads snapshots receives one like this:

- **One HTTPS `POST`** of the JSON file, unchanged, to the address the server gives you.
- **Two headers:** `Content-Type: application/json` and `Authorization: Bearer <token>`.
- **Any 2xx answer is success.** The body of the answer is not read, and a redirect is not followed.

The same snapshot may arrive more than once, because a sender tries again when it gets no answer.
Compare `header.modelHash` to see whether the model changed.

### From a pipeline without a deploy pack

Run these as the last step, from the project's directory, once the deployment has succeeded.
`SNAPSHOT_TOKEN` is the token, from your pipeline's secret store. A project that declares more than one
system runs them once for each, with `--application <name>`:

```bash
meta metadata-snapshot --environment Production --commit "$(git rev-parse HEAD)" \
  --build-version "$(git describe --tags --always)" --out snapshot.json &&
printf 'header = "Authorization: Bearer %s"\n' "$SNAPSHOT_TOKEN" |
  curl --config - --silent --show-error --fail --max-time 10 --retry 2 --retry-connrefused \
    --header "Content-Type: application/json" --data-binary @snapshot.json \
    --output /dev/null https://snapshots.example.com/in ||
echo "warning: the metadata snapshot was not sent" >&2
```

The token goes to `curl` on its input, so it is not in the process list. The last line makes the step
succeed when the server is down: a snapshot that was not sent is no reason to fail a deployment.
`--retry` also tries again on a 408 and a 429.

### Sending it from a deploy script

The compose, systemd, railway and cloudflare packs each write a `deploy.sh`. When
[`.metaobjects/settings.json`](settings.md) names a server, sending the snapshot is the last step of
each one. Without the block the scripts have no such step.

```json
"snapshotServer": {
  "address": "https://snapshots.example.com/in",
  "key": "SNAPSHOT_TOKEN",
  "store": "releases"
}
```

`key` is the **name** the token is kept under, never the token. `store` is one of `secrets.stores`;
absent, it is `secrets.default`. The scripts read the token with `keys-axi`, so the store's `product`
is `infisical` and it has a `project`. The address must be `https`; `http` is accepted for a loopback
host only (`localhost`, `127.x.x.x`, `[::1]`). It is written in the script and printed, so put no
secret in it. Generation refuses settings that break one of these rules.

The machine that runs `deploy.sh` needs the project's checkout, `meta` (the project's own in
`node_modules`, else the one on the path), `keys-axi` and `curl`.

**What is sent.** One snapshot for each system the script deployed, with the environment, the commit
and the version of the deployment. The systemd pack writes a script for each app, so a system with
three apps is sent three times. That script can also deploy an older commit: it sends only when the
checkout is the deployed commit and has no changes, since the model is read from the checkout.

**Limits.** One try takes at most 10 seconds. A connection failure, a time limit and a 5xx answer are
tried twice more, after 1 and 2 seconds; any other answer is not tried again. Writing the file may take
60 seconds, and reading the token and sending together 60 more, where the `timeout` command is
installed (it is on Linux; macOS does not have it).

**When it fails.** The script prints one warning on standard error that says what was not sent and why,
and still exits 0: a server that is down never fails a deployment. A deployment that fails keeps its
own exit status, and nothing is sent.

## Reading a snapshot (TypeScript)

```ts
import {
  InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, providerFromManifest,
} from "@metaobjectsdev/metadata";

const registry = composeRegistry([...coreProviders, providerFromManifest(snapshot.vocabulary)]);
const { root, errors } = await new MetaDataLoader({ registry, strict: true }).load([
  new InMemoryStringSource(JSON.stringify(snapshot.model), { id: "snapshot.json" }),
]);
```

1. Check `formatVersion`, then the file against the schema, then the hash.
2. Register the definitions. `providerFromManifest` returns a provider for every type and attribute
   this build does not have. List it **last**, after `coreProviders` and any provider of your own.
3. Load the model with the normal loader, in strict mode.

When both sides define a type, the reader's definition wins, and attributes only the sender has are
added to it as optional. A type the reader has never seen loads as a plain node with its name,
attributes and children.

A provider's code does not travel, so the reader does not run the sender's own validators or model
rules; the sender's load already did.
[ADR-0071](../../spec/decisions/ADR-0071-metadata-snapshots.md#what-does-not-travel) lists every
limit.

Only the TypeScript package has `providerFromManifest` today. The file itself is plain JSON.

## Versions

- **A new format version** is needed to add, remove or change a part or a header key. A reader
  refuses a `formatVersion` it does not know.
- **A new block, or a new version of one,** needs no new format version.
- **A new metamodel version** needs none either: the file carries its own vocabulary.

## The sample

The sample is Parcels, one of the applications of Quillhaven, the invented company the conformance
tests use. Its model is what `meta export` writes for that project with Quillhaven's four environments declared
in it, with the vocabulary of the build that wrote it. The dependencies, environments and checks are real
output too, and so are the purpose, lifespan and owner of the runtime block; its region and address,
and the build, node and support facts, are made up. It is a file as it was once written and is not
regenerated when the vocabulary grows, because an old snapshot must stay readable. A test
(`metadata-snapshot-format.test.ts` in the TypeScript `metadata` package) checks it against the
schema, checks the hash, and loads the model with the steps above.

It is about 500 KB, of which about 420 KB is the vocabulary, and about 62 KB with gzip.
