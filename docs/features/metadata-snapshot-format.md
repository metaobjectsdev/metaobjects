# The metadata snapshot format (version 1)

A metadata snapshot is one JSON file that carries an application's metadata to a server that reads
snapshots. The server needs nothing else: not the application's repository, its code or its
providers.

- **Schema:** [`spec/metadata-snapshot.schema.json`](../../spec/metadata-snapshot.schema.json)
- **Sample:** [`spec/metadata-snapshot.sample.json`](../../spec/metadata-snapshot.sample.json)
- **Why it is shaped this way:** [ADR-0071](../../spec/decisions/ADR-0071-metadata-snapshots.md)

This is not the [database schema snapshot](schema-snapshot-format.md), which describes tables.

No `meta` command writes or sends this file yet. This page says what the file must contain.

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
| `environment` | no | Which deployment sent it. Absent when the file was made from a repository |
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
| `runtime` | May have `purpose` (production, staging, test or development), `region`, `publicAddress`, `deployPack` |
| `dependencies` | The project's `.metaobjects/deps.lock.json`, unchanged |
| `checks` | What `meta verify --format json` printed. A check with `"ran": false` was not run, which is not a pass |
| `nodes` | Facts about single nodes, by [node id](docs-view.md): may have `address` and `generatedFiles` |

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

The schema cannot check this for you in two places. Text you write in metadata, such as a
`@default` or a description, is part of the model and travels with it, so never write a secret
there. And a block of your own holds whatever you put in it: the same three rules apply.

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
tests use. Its model is what `meta export` writes for that project, with the vocabulary of the build
that wrote it. The dependencies and checks are real output too; the build, runtime, node and support
facts are made up. It is a file as it was once written and is not
regenerated when the vocabulary grows, because an old snapshot must stay readable. A test
(`metadata-snapshot-format.test.ts` in the TypeScript `metadata` package) checks it against the
schema, checks the hash, and loads the model with the steps above.

It is about 470 KB, of which about 400 KB is the vocabulary, and about 58 KB with gzip.
