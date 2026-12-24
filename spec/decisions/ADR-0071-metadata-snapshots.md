# ADR-0071: A metadata snapshot carries its own vocabulary

## Status

**Accepted** (2026-12-23). This record registers no vocabulary: `metamodelVersion` and
`expected-registry.json` are unchanged by it. The format is version 1 and is described for
readers and writers in
[`docs/features/metadata-snapshot-format.md`](../../docs/features/metadata-snapshot-format.md).

It builds on ADR-0023 (strict provenance: every word the loader accepts comes from a registered
provider), ADR-0050 and ADR-0062 (what one provider may add to a type another provider owns) and
ADR-0059 (canonical references).

## Context

An application's metadata lives in its repository and in its build. Some uses need it somewhere
else: a server that reads snapshots from many applications and shows what each one is made of.
Three things make that harder than copying a file.

1. **The model alone cannot be read.** The loader refuses a type it has no provider for. A company
   may register types of its own through a provider ([extending with
   providers](../../docs/features/extending-with-providers.md)), and the server does not have that
   provider's code. It may also run an older MetaObjects than the application does.
2. **Loading loosely is not an answer.** A lax load (`strict: false`) keeps an attribute it does
   not know, but a node of an unknown type is reported as an error and left out, with everything
   below it. The server would show a model with holes in it.
3. **Some facts are not metadata.** Which commit was built, where it runs and whether the checks
   passed are about one build or one deployment. The model in the repository says none of that.

## Decision

### One file, four parts

| Part | What it is |
|---|---|
| `header` | Who sent the file, the versions needed to read it, and a hash of the model |
| `model` | The metadata in canonical form, as `meta export` writes it |
| `vocabulary` | The registry manifest: the definition and description of every type, subtype and attribute the sender's build knows, its own providers included |
| `facts` | Named blocks of facts that are not metadata |

All four are always present. The format is open source and lives in this repository.

### How a type the reader has never seen is loaded

The reader registers the definitions first, then reads the model with the normal loader:

```ts
const registry = composeRegistry([...coreProviders, providerFromManifest(snapshot.vocabulary)]);
const { root, errors } = await new MetaDataLoader({ registry, strict: true }).load([
  new InMemoryStringSource(JSON.stringify(snapshot.model), { id: "snapshot.json" }),
]);
```

There is no custom loader, and no looser mode. By the time the loader sees a `policy.retention`
node, `policy.retention` is a registered type like any other. A word that is in neither the
reader's vocabulary nor the carried one is still refused.

`providerFromManifest` is the one new piece. `buildRegistryManifest` already wrote a registry down
as data, and `applyProviderDefinition` already registered types from data. The function joins the
two. Its rules:

- **It adds what the reader lacks, and only that.** The reader's own definition wins for a type
  both know. Such a type may gain attributes and permitted children from the manifest. They are
  always optional, because a provider may not make another provider's type stricter (ADR-0050).
- **It is composed last.** What the reader "already has" is what is registered when its turn comes.
- **A type the reader has never seen gets a plain node class**: name, attributes and children, with
  no behaviour. A new *subtype* of a type the reader does have (a company's `field.money`) gets the
  reader's class for that type, because the loader calls that class's methods on every field.
- **It changes one registry**, the one being composed. The default registry is untouched.

### Where a fact that is not metadata goes

In a named block under `facts`, beside the model and never inside it. The model part then stays
exactly what the repository says, so its hash means "the same model" across builds and
environments, and comparing two snapshots shows model changes only.

A block has a name, a version of its own and its data. A block about single nodes names them by
node id. A reader keeps a block it does not know, so a sender can add one without waiting for a
new format version.

A fact that people should write down, review and keep with the model *is* metadata. It belongs in
the model: as an attribute from the project's own provider, or in an `attr.properties` bag.

### What an environment says about itself

A deploy script knows a short name. What that name means is in the model, on the
`environment.stage` the project declares, so the sender looks it up and writes the full name into
the header and the purpose, lifespan and owner into `runtime`. The `environments` block lists every
declared environment the same way, so a server knows of one that has had no deployment. These facts
repeat what the model says. They are written out because `environment.stage` belongs to a provider
pack: a reader should not need to know a pack's types to tell production from staging.

`purposeDeclared: false` says that the project declares no such environment. An absent `purpose`
alone could also mean a sender that did not look, and a fifth purpose word would be one the
vocabulary does not have.

### What is never sent

Data rows, secret values and code. The format has no place for them, and a sender must not put
them in a fact block of its own.

## What does not travel

A manifest is data, so what a provider does in code stays behind:

- **Validators and whole-model rules.** The sender's own load has already run them. The reader
  checks structure, attributes and references again, not the sender's custom rules.
- **Node classes.** Code that calls a method of a custom class cannot do so on a carried node.
- **A list of allowed values the reader already has.** If a newer sender uses a new value of an
  attribute the reader knows, the reader's list wins and the load reports an error. Upgrading the
  reader fixes it.
- **Three attribute names on a type's own row.** The manifest leaves out `implements`,
  `isInterface` and `isAbstract` when they are declared on a type. A model that uses such a
  declaration is refused with `ERR_UNKNOWN_ATTR`, not read wrongly.

A reader must compose this build's `coreProviders` itself. The loader works with the core classes
(entities, fields, sources), and a manifest cannot supply those.

## Alternatives considered

- **Send the provider's code.** The server would run code from every application that reports to
  it. Refused.
- **Install each company's providers on the server.** It works for one company and ties the
  server's releases to every sender's.
- **A tolerant loader that keeps unknown nodes.** A second reading of the same model, which would
  drift from the first, and it could not tell a new type from a spelling mistake.
- **Send only the definitions the model uses.** Smaller, but the reader could not show what else
  the company may declare, and "used" would need a rule in every port. The definitions repeat
  almost entirely between snapshots and compress well.
- **Write the facts into the model as attributes.** Every deployment would change the model's hash,
  and the model would no longer match its repository.

## Consequences

- A snapshot can be read without the sender's code, and years later.
- The registry manifest now has a reader outside the conformance tests. Removing a key from it, or
  changing what one means, breaks stored snapshots.
- `providerFromManifest` ships in TypeScript only. Another port that needs to read snapshots adds
  the same function over its own registry; the format does not change.
- This record covers the file. Writing it with a command, sending it and collecting facts from a
  running environment are separate decisions.
