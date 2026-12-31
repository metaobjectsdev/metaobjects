# Write your own generator

MetaObjects is a core — the typed model, the loader and registry, `verify`, `migrate`,
prompt render and reply extract — and on that core **you build the generators your
application needs**: Zod, DTOs, a client, a service layer, a data dictionary,
anything the model describes. The generators MetaObjects ships are reference examples to
eject and modify, not the product
([ADR-0034 Amendment 4](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md#amendment-4-2026-09-26--write-your-own-generator-is-the-primary-path)).

A generator is small. It is a name plus a function from the loaded model to a list of
`{ path, content }` files. The runner writes them, and `verify --codegen` re-runs it and
fails the build when committed output is stale. You register nothing for that.

## When to write one

Write a generator when **the model fully describes an output and no reference generator
emits it**, or none emits it the way your application needs it:

- a document derived from the model: AsyncAPI, a GraphQL SDL, an ER diagram, a data
  dictionary (for JSON Schema and OpenAPI, use the [stock
  generators](../features/contract-emitters.md));
- code derived from the model: a DTO or client layer for a framework nothing here ships,
  a service or repository layer in your house style, validators in another library, test
  fixtures, seed data shapes;
- data access for a store MetaObjects does not manage: MongoDB, Cassandra, Neo4j, an API
  ([the recipe](document-graph-and-wide-column-stores.md) has a MongoDB repository
  generator);
- config derived from the model: a search-index mapping, a permissions matrix, an
  analytics event catalog.

Hand-writing any of these is the anti-pattern: it drifts the day the model changes, and
nothing tells you. A generator regenerates on every model change and is drift-gated.

When a reference generator already emits what you want, run it as shipped: import it from
its package, or select it by name on the non-TypeScript ports (`meta gen --list` is the
catalog). Reach for **`eject`** when one is close and you need to change it; then edit your
copy. Hand-write
only what the model genuinely cannot express: business logic, calls to other systems.

## The shape, in every port

Every example below was run end to end — generate, then `verify --codegen` clean, then a
model change that verify convicts. Each emits one text file per concrete object listing
its fields, inherited ones included.

### TypeScript — start with the scaffold

Install once. This pair compiles what the stock `entity`, `queries` and `routes` generators
emit (SQLite shown; for Postgres use `pg` and `@types/pg` in place of `better-sqlite3` and
`@types/better-sqlite3`); the generated files import `drizzle-orm`, `zod`, `fastify` and a
driver, and `npm` does not add optional peers for you:

```bash
npm i -D @metaobjectsdev/cli @metaobjectsdev/codegen-ts @metaobjectsdev/metadata typescript @types/better-sqlite3
npm i @metaobjectsdev/runtime-ts drizzle-orm zod fastify better-sqlite3
```

Then:

```bash
meta generator new field-list            # --scope entity (default) | package | model
meta gen                                 # runs it
meta verify --codegen                    # gates it
npx tsc -p tsconfig.codegen.json         # typechecks it (meta gen does not)
```

`meta generator new` writes `codegen/generators/field-list.ts` — a commented generator that
already runs and emits JSON describing each object — and adds its import and its entry to
`metaobjects.config.ts`. Edit the emit from there. The core of it is this:

```ts
import { isAbstract, perEntity, type Generator } from "@metaobjectsdev/codegen-ts";

export function fieldListGenerator(): Generator {
  return {
    name: "field-list",                          // shows in diagnostics
    filter: (obj) => !isAbstract(obj),           // ctx.entities has EVERY object, abstract ones too
    generate: perEntity((obj) => ({              // perPackage / perModel for other scopes
      path: `field-list/${obj.name}.txt`,        // relative to outDir
      content: obj.fields()                      // fields() includes inherited fields
        .map((f) => `${f.name}: ${f.subType}${f.resolvedIsArray() ? "[]" : ""}${f.isRequired ? "" : "?"}`)
        .join("\n") + "\n",
    })),
  };
}
```

Wire it by hand, if you did not use the scaffold: import it in `metaobjects.config.ts` and
add `fieldListGenerator()` to `generators: [...]`.

### Python — start with the scaffold

`metaobjects generator new field-list` writes a commented, working generator into
`codegen/generators/field_list.py` (with an empty `__init__.py` in `codegen/` and
`codegen/generators/`) and prints the `module:symbol` entry to wire into
`metaobjects.config.yaml` — like `eject`, it never edits the config itself. The field-list
shape (what you edit the scaffold into):

```python
from metaobjects.codegen.model_walk import EmittedFile, field_is_array, is_abstract, is_required, per_entity


class FieldList:
    name = "field-list"  # shows in diagnostics

    def filter(self, obj):  # ctx.entities is EVERY object, abstract bases included
        return not is_abstract(obj)

    def generate(self, ctx):
        def one(obj, _ctx):
            lines = [
                f"{f.name}: {f.sub_type}{'[]' if field_is_array(f) else ''}{'' if is_required(f) else '?'}"
                for f in obj.fields()  # fields() RESOLVES: inherited fields included
            ]
            return EmittedFile(path=f"field-list/{obj.name}.txt", content="\n".join(lines) + "\n")

        return per_entity(one)(ctx)


def field_list():  # the module:symbol target — a function returning the generator
    return FieldList()
```

List it under a target's `generators` in `metaobjects.config.yaml`, the generator list
`metaobjects gen` runs:

```yaml
# metaobjects.config.yaml
metadata: metaobjects
targets:
  main:
    outDir: gen
    generators: [codegen.generators.field_list:field_list]
```

```bash
metaobjects gen
metaobjects verify --codegen
```

The symbol must be the generator INSTANCE or a function
returning one — not the class: a class has a `generate` attribute, so it would be taken as
the generator itself. `metaobjects.codegen.model_walk` is the one import for model reads
(`is_required`, `max_length`, `field_is_array`, `enum_values`, `object_ref_target`,
`description`, `primary_key_fields`, `package_of`, `route_path`) — use it rather than
`field.attr(...)`, which is OWN-ONLY in Python and drops what a field inherits.

For ROUTE-SHAPED output — a typed client, an OpenAPI document, a custom router —
`metaobjects.codegen.route_surface.route_surface(entity, prefix)` returns the REST collection
path (with the prefix), the item path, the id field and the verbs an entity is served at, or
`None` when no router serves it. It composes the router's own predicates and naming rather
than recomputing a path, so a surface it returns is byte-for-byte what the generated router
serves.

### C#

C# generators run from a console project, `codegen/`, whose generator list is
`codegen/Generators.cs`. `dotnet meta gen` and `dotnet meta verify --codegen` always run it
(`dotnet run --project codegen`). `dotnet meta init` writes the project; by hand it is three
files:

`codegen/Codegen.csproj`

```xml
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net8.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
  <ItemGroup>
    <!-- the version of your `dotnet meta` tool -->
    <PackageReference Include="MetaObjects.Codegen" Version="1.1.*" />
  </ItemGroup>
</Project>
```

`codegen/Generators.cs`

```csharp
using MetaObjects.Codegen;

public static class Generators
{
    public static IReadOnlyList<IGenerator> All { get; } =
    [
        new Codegen.Generators.FieldListGenerator(),
    ];

    public static GenConfig Configure(GenConfig config) => config;
}
```

`codegen/Program.cs`

```csharp
using MetaObjects.Codegen;
return CodegenCli.Run(args, Generators.All, Generators.Configure);
```

`codegen/generators/FieldListGenerator.cs`

```csharp
using MetaObjects.Codegen;

namespace Codegen.Generators;

public sealed class FieldListGenerator : IGenerator
{
    public string Name => "field-list";   // shows in diagnostics

    public IEnumerable<EmittedFile> Generate(GenContext ctx) =>
        ctx.Entities.Where(o => !o.IsAbstract)          // EVERY object arrives, abstract bases included
            .Select(o => new EmittedFile(
                $"field-list/{o.Name}.txt",
                // Fields() and ResolvedIsArray() RESOLVE through `extends`.
                string.Join("\n", o.Fields().Select(f => $"{f.Name}: {f.SubType}{(f.ResolvedIsArray() ? "[]" : "")}")) + "\n"));
}
```

```bash
dotnet meta gen metaobjects --out gen
dotnet meta verify --codegen metaobjects --out gen
```

Every entry in `Generators.All` runs; `--generators <names>` narrows a run to the entries
named and never adds one. Model reads:
`field.Attr(name)` resolves; `IsArray` is the own flag, `ResolvedIsArray()` resolves;
`field.EffectiveEnumValues`, `field.MaxLength`; `ValueObjectNames.ResolveFieldRef(field,
ctx.Root)` resolves an `@objectRef` package-locally; `CSharpNaming.RoutePath(obj)` is the
REST collection segment. Constants come from `using static
MetaObjects.Core.Field.FieldConstants;`.

### Java

In a codegen Maven module (the one `mvn metaobjects:eject` scaffolds, or any module the
plugin has as a `<dependency>`), extend `FileEmittingGenerator` and read the model through
`ModelWalk` — both in `metaobjects-codegen-base`:

```java
package com.acme.codegen;

import com.metaobjects.generator.FileEmittingGenerator;
import com.metaobjects.generator.ModelWalk;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;

import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;

public class FieldListGenerator extends FileEmittingGenerator {
    @Override
    protected List<EmittedFile> generate(MetaDataLoader loader) {
        List<EmittedFile> out = new ArrayList<>();
        for (MetaObject o : ModelWalk.concreteObjects(loader)) {        // abstract bases skipped
            String body = ModelWalk.fields(o).stream()                   // inherited fields included
                .map(f -> f.getName() + ": " + f.getSubType() + (ModelWalk.isArray(f) ? "[]" : ""))
                .collect(Collectors.joining("\n"));
            out.add(new EmittedFile("field-list/" + ModelWalk.name(o) + ".txt", body + "\n"));
        }
        return out;
    }
}
```

```xml
<generator>
  <classname>com.acme.codegen.FieldListGenerator</classname>
  <args><outputDir>${project.basedir}/generated/field-list</outputDir></args>
</generator>
```

`mvn metaobjects:generate` runs it; `mvn metaobjects:verify` regenerates in memory
and diffs. Extra `<args>` reach the generator through `getArg(name, default)`. Three JVM
traps `ModelWalk` exists to close: `getName()` is the fully-qualified `shop::Customer`
(use `ModelWalk.name`), `isArray()` is the own flag (use `ModelWalk.isArray`), and
`getMetaAttr(name, false)` is own-only. `ModelWalk.fields` lists an object's own fields
before inherited ones — the other ports list inherited fields first. Build output maps with
`LinkedHashMap`, never `Map.of`: its iteration order changes between JVM runs, and verify
would report drift that is not there.

### Kotlin

The same SPI, the same base class:

```kotlin
package com.acme.codegen

import com.metaobjects.generator.FileEmittingGenerator
import com.metaobjects.generator.ModelWalk
import com.metaobjects.loader.MetaDataLoader

class KtFieldListGenerator : FileEmittingGenerator() {
    override fun generate(loader: MetaDataLoader): List<EmittedFile> =
        ModelWalk.concreteObjects(loader).map { o ->                  // abstract bases skipped
            val body = ModelWalk.fields(o).joinToString("\n") { f ->   // inherited fields included
                "${f.name}: ${f.subType}${if (ModelWalk.isArray(f)) "[]" else ""}"
            }
            EmittedFile("field-list/${ModelWalk.name(o)}.txt", "$body\n")
        }
}
```

Wire it with `<classname>com.acme.codegen.KtFieldListGenerator</classname>` from a module
built with `kotlin-maven-plugin`.

A generator that emits a type, module, barrel entry, route segment or file path into a scope
it shares with other generators should claim each name as it emits it, so a real clash is
refused with `ERR_NAME_COLLISION` naming both claimants instead of one file silently
overwriting another. The call: TypeScript `ctx.claim?.(scope, name, claimant, remedy)`
(optional — absent on a direct `.generate(ctx)` call outside `runGen`), C#
`ctx.Claim(scope, name, claimant, remedy)`, Python `ctx.claim(scope, name, claimant,
remedy)`. The `scope` is a short label for where the name lives (a generated package
directory, the barrel of a target), the `claimant` the metadata node as its
`resolutionKey()` (C# `ResolutionKey()`, Python `resolution_key()`), and the `remedy` the
sentence the refusal prints.
The same claimant claiming again is not a collision, and one name in two scopes is two
names. The JVM ports take no claim call: their file writer refuses an output path two
generators emit with different content in one run (byte-identical duplicates collapse), and
nothing checks emitted names.

## What you can rely on: the authoring surface

Each port names the part of its codegen engine you write a generator against, in four roles:
the generator interface, the model walk, the code writer and the naming helpers. The list per
port is the `surface` block of `fixtures/generator-registry-conformance/registry.json`. That
surface is versioned with the port's codegen package under the
[compatibility policy](../compatibility-policy.md): a name in it is not removed or renamed
without a major. The rest of the engine is internal. You may import it, and it may change in
any release (ADR-0034 Amendment 12). In TypeScript the surface is reached through
`@metaobjectsdev/codegen-ts/engine`, and its names are listed in
`server/typescript/packages/codegen-ts/test/authoring-surface.snapshot.json`.

When your generator writes something another part of the run asks about, declare it in one
place. In TypeScript that is `provides` on the generator:

```ts
const generator: Generator = {
  name: "acme-routes",
  // The api reference lists the verbs these routes mount; agent/ui.md and
  // the entity tier read the other keys (entityModule, queries, names, reportExport, uiTier,
  // apiDocs).
  provides: { routes: { framework: "fastify", expose: ["list", "get"] } },
  generate: (ctx) => [/* ... */],
};
```

Nothing in the run matches a generator by its name, so your own generator is seen the same
way as the stock one it replaces. The single-purpose markers that came before (`emitsQueries`,
`mountsRoutes`, `emitsUiTier` and the rest) are no longer read. Since 1.3.0 `meta gen` refuses a generator that carries one (`emitsEntityModule`,
`emitsQueries`, `emitsNames`, `emitsReportExport`, `emitsUiTier`, `emitsHonoRoutes`,
`mountsRoutes`, `emitsApiDocs`, `emitsModelDocs`) and names the `provides` key that replaces it,
and a copy is no longer treated as providing something because of its name. An owned 1.2 copy
must be re-ejected (`meta eject <name> --force`) or edited to declare `provides`.

The declaration also narrows what a generator is offered. Queries and route files import the
entity module. So in a run with a `provides.entityModule` generator, `ctx.matches` is false, for a
generator declaring `provides.queries` or `provides.routes`, on an object that no entity-module
generator's `filter` accepts. The run warns, naming the generator and the object, and the API
reference and the OpenAPI document leave out the same query helpers and routes. Widen the
entity-module generator's filter, or narrow the other generator's.

## Reads outside the model: declare them, or `meta gen` may skip your output

`meta gen` skips a run when nothing it is built from has changed ([ADR-0064](../../spec/decisions/ADR-0064-skip-codegen-when-nothing-changed.md)).
That key covers the loaded model, the engine, the config, the owned generator files and the
template roots. Anything else your generator reads has to be declared, or a change to it will
not regenerate. In TypeScript, on the `Generator` object:

- a file or directory under the project it reads: `inputs: ["prompts"]` (relative to the project root; a directory counts every file under it);
- the raw metadata source files beside the loaded model, for their comments: `readsMetadataSources: true`;
- something the key cannot name in advance (the network, an environment variable): `cache: false`. A run that includes that generator never skips.

```ts
generators: [entityFile(), { ...redactionGenerator(), inputs: ["prompts"] }],
```

Java and Kotlin (`cacheable()` and `extraInputs()`) and C# (`Cacheable`, `ExtraInputs`) carry
the same declarations on their `Generator` interface; Python reads a `cacheable` attribute and
`declared_extra_inputs`. A declaration that over-counts costs one
extra render; a missing one can skip a change, so when in doubt declare it. `meta gen --force`
renders everything, and CI's `verify --codegen` renders everything regardless of the key.

## Safety-relevant output: set `handEdits: "overwrite"`

A generator whose output enforces something (a redaction rule, an audit log, an auth check)
needs one more setting. The default is `handEdits: "keep"`: someone can hand-edit the emitted
file, and `meta gen` merges that edit into fresh output. `meta verify --codegen` fails on it in a
project that sets `verify.handEdits` to `"fail"` (what `meta init` writes), but passes in one that
allows hand edits: there, a line appended to a generated client survived `meta gen` (status
`merged`) and `verify --codegen` exited 0. For a redaction rule that is a silent hole.

Set `handEdits: "overwrite"` on that generator. A hand edit is then discarded and named in the
run's warnings, and the committed file always equals fresh output. One line, on the entry in
`metaobjects.config.ts`:

```ts
generators: [entityFile(), { ...redactionGenerator(), handEdits: "overwrite" }],
```

Seen: with it set, `meta verify --codegen` exits 1 on an edited file (`edited by hand; its
generator sets handEdits: "overwrite", so 'meta gen' replaces it with fresh output`), and
`meta gen` prints `overwrote hand-edited <path> with fresh output` and restores it.
The setting is per generator, and an edited file is discarded only when it is one `gen` has a record of writing.

The same trap exists one layer up, in the model. `meta gen` loads metadata **leniently**: an
unknown attribute is a warning, and generation goes on. A typo'd `@sensitve` on a field
silently changes what your generator sees, so a redaction keyed on `@sensitive` quietly stops
applying. `meta gen --strict` makes an unknown attribute an error (exit 1, nothing written).
`meta verify` always rejects it. Use `--strict` in CI for any project whose generators
enforce something.

## Reading the model correctly — the one rule

**Read through the resolving accessors.** `extends` is a reference to a parent, not a copy
of it, so what a field or object inherits lives on the parent and only the resolving reads
see it ([ADR-0039](../../spec/decisions/ADR-0039-own-accessor-discipline.md)). The own-only
forms compile, pass every fixture without inheritance, and are silently wrong on a real
model.

| | Resolving — use | Own-only — avoid |
|---|---|---|
| TypeScript | `fields()`, `attr(n)`, `isRequired`, `maxLength`, `resolvedIsArray()` | `ownFields()`, `ownAttr(n)`, the raw `isArray` |
| Python | `model_walk.*`, `node.attrs().get(n)`, `fields()` | `attr(n)` (own in Python), `own_fields()`, `is_array` |
| C# | `Fields()`, `Attr(n)`, `ResolvedIsArray()`, `EffectiveEnumValues` | `OwnFields()`, `OwnAttr(n)`, `IsArray`, `EnumValues` |
| Java / Kotlin | `ModelWalk.*`, `getMetaFields()`, `getMetaAttr(n)` | `getMetaAttr(n, false)`, `isArray()`, `getName()` for the bare name |

Two more reads every generator needs: which objects (the runner hands you every object,
abstract bases included, so filter) and the target of an `@objectRef` (resolve it with
the port's helper — `objectRefTarget` / `object_ref_target` / `ResolveFieldRef` /
`ModelWalk.objectRefTarget` — never by matching a short name, because two packages can
declare the same one).

To select by package, use the effective package, never the node's `package` property. A
package declared once on the file root (`"metadata.root": { "package": "acme::tasks" }`) is
the file's default: `obj.package` is `undefined` for every object in that file (it is only the
package the node declares itself), while `effectivePackage(obj)` returns `acme::tasks`, as
`obj.resolutionKey()` does. So `filter: (obj) => effectivePackage(obj) === "acme::tasks"`.

TypeScript's public helpers for the rest: `enumValues`, `objectRefTarget`,
`effectivePackage`, `packageToPath`, `toCamelCase` / `toPascalCase` / `toSnakeCase` /
`pluralize`, `servedPath(obj, prefix)` (the address the reference routes serve), and the
predicates `isAbstract`, `hasAnyRdbSource`, `servesReadApi`, `servesWriteApi`,
`isProjection` — all from `@metaobjectsdev/codegen-ts`. The config's `apiPrefix` reaches a
generator as `ctx.renderContext?.apiPrefix`.

## Output: any format

`content` is the file as written — TypeScript, JSON, YAML, SQL, Markdown. No port formats
it or adds a header for you. On TypeScript, C# and Python a header is optional: the write
decision uses the committed `.metaobjects/.gen-state/.hashes/`, so a JSON file is
protected like any other. On the JVM, `FileEmittingGenerator` routes a file whose content
carries the `GENERATED` header comment through the ownership guard and writes a file that
cannot carry one (JSON) as given.

Make output deterministic: the same model must produce the same bytes, or `verify` will
report drift on every run.

## Two worked examples: JSON Schema and OpenAPI 3.1

These are **examples of writing a generator, not the way to get those files.** For the
documents themselves, use the stock [`contract-schema` and `openapi`
generators](../features/contract-emitters.md). They follow the full REST contract and are
held to it, and these examples are not. Nothing promises the examples' output across
releases. Each is exercised by a test so it keeps running against the current engine.

| Port | Files | Gated by |
|---|---|---|
| TypeScript | [`generators/typescript/json-schema.ts`](generators/typescript/json-schema.ts), [`openapi.ts`](generators/typescript/openapi.ts) | `cli/test/integration/recipe-generators.test.ts` (copied verbatim into a fresh `meta init` project, typechecked, generated, verified) |
| Python | [`generators/python/json_schema.py`](generators/python/json_schema.py) (both generators) | `server/python/tests/codegen/test_recipe_generators.py` |
| C# | [`generators/csharp/JsonSchemaGenerator.cs`](generators/csharp/JsonSchemaGenerator.cs) (both generators) | compiled into `MetaObjects.Codegen.Tests`, run by `RecipeGeneratorTests` |
| Java | [`generators/java/JsonSchemaGenerator.java`](generators/java/JsonSchemaGenerator.java), [`OpenApiGenerator.java`](generators/java/OpenApiGenerator.java) | `codegen-base` `RecipeGeneratorsCompileRunTest` |
| Kotlin | [`generators/kotlin/JsonSchemaGenerator.kt`](generators/kotlin/JsonSchemaGenerator.kt) (JSON Schema only) | `codegen-kotlin` `RecipeGeneratorCompileRunTest` |

The JSON Schema generator emits one draft 2020-12 schema per concrete object, following
the cross-port wire encodings (decimals as strings, currency as integer minor units,
temporals as ISO strings — [api-contract.md](../features/api-contract.md#type-encodings-tier-1-invariant)).
The OpenAPI generator emits one 3.1 document for the model: every concrete object as a
component schema, and the reference CRUD paths for each object with a source.

## See also

- [A typed fetch client for the reference routes](typed-client-for-the-reference-routes.md):
  one owned TypeScript generator, run and drift-gated against the stock routes.
- [Own your codegen](../features/own-your-codegen.md) — ejecting a reference generator,
  and how each port protects hand edits.
- [Codegen concepts](../features/codegen-concepts.md) — scopes, programmatic vs Mustache
  generators, preserving hand edits.
