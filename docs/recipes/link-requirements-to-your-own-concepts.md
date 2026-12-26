# Link requirements to your own concepts

`@implementedBy` points at an entity or one of its members. Most of what a project promises is
about something else: a rule number, a tool, a job, a policy.

This guide shows how to link a requirement to your own concepts and prove each promise with a
test. The `constant` provider and generator below are a recipe you copy into your own project —
not a built-in part of MetaObjects.

## Four steps, in order

1. **Put the fact in the model.** A number or name a requirement states is a `constant` node.
   Generate the code constant from it so application code and tests import one source. Add a
   type of your own only when a generator needs more structure than one scalar (for example, a
   lookup table or a set of bands that must agree).
2. **Declare the link.** Add an optional attribute to `requirement.*` in your own provider with
   a `ref` naming the type it points at. The loader resolves it on every load and refuses a
   link to something renamed, removed, or of another kind (`ERR_REF_UNRESOLVED`,
   `ERR_REF_WRONG_KIND`). `meta verify` counts any resolved `ref` link between a requirement
   and a non-requirement node (in either direction) as a typed link.
3. **Bind a test.** Wire the `requirement-tests` generator, or name your own test with the
   exact generated identity. Run your tests with JUnit XML output and pass the file to
   `meta verify --requirement-results`. A link proves both ends exist; only a passing bound
   test proves the behaviour ran, and `meta verify` reports which it has.
4. **Add attributes your generators read.** When a generator needs extra data on a node,
   declare the attribute in your provider and read it in the generator. The loader checks its
   type, and `meta verify --codegen` holds the generated output to it.

### Two things not to do

- **Do not add an attribute that tells a tool what to search for** (a file path, symbol name,
  or pattern to grep in tests or prose). A search hint matches comments and unrelated code and
  goes stale silently.
- **Do not resolve a link inside a generator.** A plain string attribute that one generator
  looks up by hand skips the loader's checks and breaks only when that generator runs. Put
  `ref` on the attribute in your provider so the loader checks it everywhere.

## Worked example (TypeScript)

The working code for this recipe lives in [`examples/small-app/`](../../examples/small-app/)
and is exercised on every change by
[`small-app-example.test.ts`](../../server/typescript/packages/cli/test/integration/small-app-example.test.ts).
The app is a small job run log that rejects any event-log line larger than a declared byte
limit (`maxEventLineBytes = 4096`).

### 1. Define the `constant` provider and link attribute

Register four scalar constant subtypes (`int`, `decimal`, `string`, `boolean`), admit
`constant.*` at the document root, and extend `requirement.functional` and
`requirement.architectural` with an optional `@dependsOnValue` array referencing `constant`.

Two details worth knowing: `value` is a reserved structural key (`ERR_RESERVED_ATTR`), so the
attribute is named `literal`; and there is no decimal attribute value type, so
`constant.decimal` carries a `double`.

```ts
// examples/small-app/codegen/constants-provider.ts
import {
  ATTR_SUBTYPE_BOOLEAN,
  ATTR_SUBTYPE_DOUBLE,
  ATTR_SUBTYPE_INT,
  ATTR_SUBTYPE_STRING,
  MetaData,
  REQUIREMENT_SUBTYPE_ARCHITECTURAL,
  REQUIREMENT_SUBTYPE_FUNCTIONAL,
  TYPE_METADATA,
  TYPE_REQUIREMENT,
  TypeId,
  type MetaDataTypeProvider,
} from "@metaobjectsdev/metadata";

class MetaConstant extends MetaData {}

const CONSTANT_SUBTYPES = [
  ["int", ATTR_SUBTYPE_INT, "Integer constant."],
  ["decimal", ATTR_SUBTYPE_DOUBLE, "Decimal constant (stored as a double attribute value)."],
  ["string", ATTR_SUBTYPE_STRING, "String constant."],
  ["boolean", ATTR_SUBTYPE_BOOLEAN, "Boolean constant."],
] as const;

export const constantsProvider: MetaDataTypeProvider = {
  id: "runlog-constants",
  dependencies: ["metaobjects-core-types", "metaobjects-requirements"],
  description: "Adds scalar constant.* nodes and @dependsOnValue links from requirements.",
  registerTypes(registry): void {
    for (const [subType, valueType, description] of CONSTANT_SUBTYPES) {
      registry.register({
        typeId: new TypeId("constant", subType),
        description,
        factory: (typeId, name) => new MetaConstant(typeId, name),
        childRules: [],
        attributes: [
          {
            name: "literal",
            valueType,
            required: true,
            description: "The scalar value emitted into generated code.",
          },
        ],
      });
    }

    registry.extend(TYPE_METADATA, "root", {
      childRules: [{ childType: "constant", childSubType: "*", childName: "*" }],
    });

    const dependsOnValue = {
      name: "dependsOnValue",
      valueType: ATTR_SUBTYPE_STRING,
      isArray: true,
      required: false,
      ref: { targetType: "constant" },
      description: "Constants whose values this requirement relies on.",
    };

    registry.extend(TYPE_REQUIREMENT, REQUIREMENT_SUBTYPE_FUNCTIONAL, {
      attributes: [dependsOnValue],
    });
    registry.extend(TYPE_REQUIREMENT, REQUIREMENT_SUBTYPE_ARCHITECTURAL, {
      attributes: [dependsOnValue],
    });
  },
};
```

### 2. Declare the constant and link the requirement

Declare the number once and point the requirement at it. Notice the requirement names
`maxEventLineBytes` in its statement rather than repeating `4096` in prose, and carries
`dependsOnValue` instead of `@implementedBy`.

<!-- meta-example: external-provider -->
```yaml
# examples/small-app/metaobjects/meta.rules.yaml
metadata:
  package: runlog
  children:
    - constant.int:
        name: maxEventLineBytes
        literal: 4096
        description: Maximum size in bytes of one JSON line in the event log.

    - requirement.functional:
        name: EventLog
        level: 3
        status: live
        statement: The event log only accepts well-formed lines within the configured size limit.
        counterexample: A malformed or oversized line enters the run fold.
        children:
          - requirement.functional:
              name: OversizedLinesRejected
              level: 4
              status: live
              statement: An event line larger than the size set by maxEventLineBytes is rejected with its line number.
              counterexample: A line over maxEventLineBytes bytes is parsed as a valid event.
              dependsOnValue: [maxEventLineBytes]
```

### 3. Generate the code constant

Walk `ctx.loadedRoot.children()` for `constant` nodes (`ctx.entities` holds objects only) and emit
one file per constant. Setting `handEdits: "overwrite"` ensures a hand edit to the generated
constant fails `meta verify --codegen` instead of being silently merged. Setting `sourceNode`
records which model node produced the file in `.metaobjects/.gen-state/.hashes/`.

```ts
// examples/small-app/codegen/constants-generator.ts
import { toSnakeCase, type EmittedFile, type Generator, type TargetOption } from "@metaobjectsdev/codegen-ts";

export function constantsFile(options?: TargetOption): Generator {
  return {
    name: "constants-file",
    ...(options?.target !== undefined && { target: options.target }),
    handEdits: "overwrite",
    generate(ctx): EmittedFile[] {
      const constants = ctx.loadedRoot
        .children()
        .filter((node) => node.type === "constant")
        .sort((a, b) => a.resolutionKey().localeCompare(b.resolutionKey()));

      return constants.map((node) => {
        const literal = node.attr("literal");
        const symbol = toSnakeCase(node.name).toUpperCase();
        const description = node.attr("description");
        const header = typeof description === "string" ? `/** ${description} */\n` : "";
        return {
          path: `constants/${node.name}.ts`,
          sourceNode: node.resolutionKey(),
          content: `${header}export const ${symbol} = ${JSON.stringify(literal)};\n`,
        };
      });
    },
  };
}
```

Wire both into `metaobjects.config.ts`:

```ts
// examples/small-app/metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
import { docsSiteFile, entityFile, jsonSchemaFile, renderHelper } from "@metaobjectsdev/codegen-ts/generators";
import { constantsFile } from "./codegen/constants-generator";
import { constantsProvider } from "./codegen/constants-provider";

export default defineConfig({
  outDir: "src/generated",
  outputLayout: "flat",
  providers: [constantsProvider],
  targets: {
    contract: { outDir: "src/generated", runtime: false },
    schema: { outDir: "schema" },
    docs: { outDir: "docs/generated" },
  },
  generators: [
    entityFile({ target: "contract" }),
    constantsFile({ target: "contract" }),
    renderHelper({ target: "contract" }),
    jsonSchemaFile({ target: "schema" }),
    docsSiteFile(),
  ],
});
```

Running `meta gen` writes `src/generated/constants/maxEventLineBytes.ts`:

```ts
/** Maximum size in bytes of one JSON line in the event log. */
export const MAX_EVENT_LINE_BYTES = 4096;
```

Application code imports `MAX_EVENT_LINE_BYTES` from that generated file (`examples/small-app/src/store.ts`):

```ts
if (Buffer.byteLength(line, "utf8") > MAX_EVENT_LINE_BYTES) {
  throw new Error(`${where}: line exceeds ${MAX_EVENT_LINE_BYTES} bytes`);
}
```

### 4. Bind a test and pass JUnit XML to `meta verify`

A requirement's generated test identity is `<package>::<path> [<unit>]`. Because
`OversizedLinesRejected` links to a constant rather than `@implementedBy`, its unit is `*`, so
its identity is `runlog::EventLog.OversizedLinesRejected [*]` (and its witness key is
`req_runlog_EventLog_OversizedLinesRejected`).

You can wire `requirementTests({ framework: "bun", warnUncovered: false })` in
`metaobjects.config.ts` to scaffold one stub per requirement and fill in the assertion (the
three-way merge preserves your code on regeneration), or name your own test verbatim by the
generated identity as `examples/small-app/tests/requirements.test.ts` does:

```ts
// examples/small-app/tests/requirements.test.ts
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_EVENT_LINE_BYTES } from "../src/generated/constants/maxEventLineBytes.js";
import { readEvents } from "../src/store.js";

test("runlog::EventLog.OversizedLinesRejected [*]", () => {
  const dir = mkdtempSync(join(tmpdir(), "runlog-req-"));
  try {
    const log = join(dir, "events.jsonl");
    const valid = JSON.stringify({
      runId: "r1",
      job: "nightly-backup",
      kind: "started",
      at: "2026-01-05T10:00:00Z",
    });
    const oversized = JSON.stringify({
      runId: "r2",
      job: "nightly-backup",
      kind: "started",
      at: "2026-01-05T10:00:01Z",
      padding: "x".repeat(MAX_EVENT_LINE_BYTES),
    });
    writeFileSync(log, `${valid}\n${oversized}\n`, "utf8");
    expect(() => readEvents(log)).toThrow(`events.jsonl:2: line exceeds ${MAX_EVENT_LINE_BYTES} bytes`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

Run `meta gen`, run the test with JUnit XML output, and hand the file to `meta verify`:

```sh
meta gen
bun test tests/requirements.test.ts --reporter=junit --reporter-outfile=results.xml
meta verify --prompts templates --requirement-results results.xml --require-verified --require-implementers
```

Or require verified results in `.metaobjects/config.json` (shared by every language):

```json
{
  "schema_version": 1,
  "verify": {
    "requirements": {
      "verified": "required"
    }
  }
}
```

### What fails when something drifts

The test suite verifies all four failure modes against `examples/small-app/`:

| Change | What catches it | Result |
|---|---|---|
| Remove the size check in `src/store.ts` and re-run `bun test` | `meta verify --requirement-results results.xml --require-verified` | Exits 1 with `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` naming `EventLog.OversizedLinesRejected` |
| Change `literal: 4096` to `literal: 2048` without running `meta gen` | `meta verify --codegen` | Exits 1 reporting drift on `constants/maxEventLineBytes.ts` |
| Change `dependsOnValue` to `[noSuchConstant]` | The loader on every `verify` | Exits 1 with `ERR_REF_UNRESOLVED` |
| Point `dependsOnValue` at an entity (`[Run]`) | The loader on every `verify` | Exits 1 with `ERR_REF_WRONG_KIND` |

## The other five languages

The TypeScript example above is run by this repository's test suite. For the other five
languages, the settings, option names, and emitted file shapes below are checked against each
port's config reader, provider API, and `requirement-tests` generator.

Every port shares `.metaobjects/config.json` for `verify.requirements.verified: "required"`.
Outside TypeScript, `requirement-tests` writes machine-owned test files whose test methods are
named by `witnessKey` (`req_runlog_EventLog_OversizedLinesRejected`), calling a witness you
implement.

### Python

- **Provider (`codegen/constants_provider.py`):** create a `Provider("runlog-constants", dependencies=("metaobjects-core-types", "metaobjects-requirements"))`, register each `TypeDefinition(type="constant", sub_type=..., factory=lambda t, s, n: MetaData(t, s, n), attrs=[AttrSchema("literal", ..., required=True)])`, call `registry.extend("metadata", "root", child_rules=[ChildRule("constant", "*", "*")])`, and extend `("requirement", "functional")` and `("requirement", "architectural")` with `AttrSchema("dependsOnValue", "string", is_array=True, required=False, ref=ReferenceFacet(target_type="constant"))`.
- **Settings (`metaobjects.config.yaml`):**

```yaml
metadata: metaobjects
providers: ["codegen.constants_provider:provider"]
targets:
  main:
    outDir: generated
    generators:
      - codegen.generators.constants:constants
      - requirement-tests
requirementTests:
  witnessModule: tests.requirement_witnesses
  grain: concern
  warnUncovered: false
```

- **Files written:** your generator writes e.g. `generated/constants/max_event_line_bytes.py`:

```python
MAX_EVENT_LINE_BYTES: int = 4096
```

  `requirement-tests` writes `generated/requirements/conftest.py` and
  `generated/requirements/test_runlog_requirements.py`, calling
  `tests.requirement_witnesses.req_runlog_EventLog_OversizedLinesRejected()`.
- **Test and verify:**

```sh
pytest --junitxml=junit.xml
metaobjects verify --requirement-results junit.xml --require-verified
```

### Java

- **Provider (`com.example.vocab.ConstantsProvider`):** implement `MetaDataTypeProvider` with
  `getDependencies()` returning `new String[]{"core-types", "requirement-types"}`. Call
  `registry.registerType(...)` for each `constant.*` subtype and
  `registry.extendStructuralChild("metadata", "root", "constant", "*")`. Because the fluent
  builder's `attrRef` helper is package-private on the JVM, declare the `ref`-facet
  `@dependsOnValue` extension as a JSON provider definition (`spec/metamodel-definitions.md`
  format) and apply it with
  `registry.applyProviderExtends(SpecMetamodelReader.fromJson(definitionJson), getProviderId(), Map.of())`.
- **Settings (`pom.xml`, `metaobjects-maven-plugin`):** put the vocabulary and codegen modules
  under `<dependencies>` of the plugin, list the provider under `<providers>`, and list your
  `FileEmittingGenerator` beside `JUnitRequirementTestsGenerator`:

```xml
<configuration>
  <providers>
    <provider>com.example.vocab.ConstantsProvider</provider>
  </providers>
  <generators>
    <generator>
      <classname>com.example.codegen.ConstantsGenerator</classname>
      <args>
        <outputDir>${project.basedir}/src/main/java</outputDir>
      </args>
    </generator>
    <generator>
      <classname>com.metaobjects.generator.spring.JUnitRequirementTestsGenerator</classname>
      <args>
        <outputDir>${project.basedir}/src/test/java</outputDir>
        <testPackage>com.example.requirements</testPackage>
        <witnessClass>com.example.requirements.RequirementWitnesses</witnessClass>
        <grain>concern</grain>
        <warnUncovered>false</warnUncovered>
      </args>
    </generator>
  </generators>
</configuration>
```

- **Files written:** your generator writes e.g. `src/main/java/com/example/constants/RunlogConstants.java`:

```java
package com.example.constants;

public final class RunlogConstants {
    public static final int MAX_EVENT_LINE_BYTES = 4096;
    private RunlogConstants() {}
}
```

  `JUnitRequirementTestsGenerator` writes `Requirements_runlog_Witnesses.java` and
  `Requirements_runlog_Test.java` under `com/example/requirements/`. Annotate each witness
  method in `RequirementWitnesses` with `@Override`.
- **Test and verify:**

```sh
mvn test
mvn metaobjects:verify \
  -Dmeta.verify.requirementResults=target/surefire-reports/TEST-com.example.requirements.Requirements_runlog_Test.xml \
  -Dmeta.verify.requireVerified=true
```

### Kotlin

- **Provider:** the same JVM `MetaDataTypeProvider` and `SpecMetamodelReader.fromJson(...)` +
  `registry.applyProviderExtends(...)` call as Java, written in Kotlin.
- **Settings (`pom.xml`, `metaobjects-maven-plugin`):** the same `<providers>` block and
  `FileEmittingGenerator` entry, pairing with
  `com.metaobjects.generator.kotlin.KotlinRequirementTestsGenerator` (same args: `outputDir`,
  `testPackage`, `witnessClass`, `grain`, `warnUncovered`).
- **Files written:** your generator writes e.g. `src/main/kotlin/com/example/constants/RunlogConstants.kt`:

```kotlin
package com.example.constants

object RunlogConstants {
    const val MAX_EVENT_LINE_BYTES: Int = 4096
}
```

  `KotlinRequirementTestsGenerator` writes `Requirements_runlog_Witnesses.kt` and
  `Requirements_runlog_Test.kt` under `com/example/requirements/`. Write your witness class in
  Kotlin with `override fun req_runlog_EventLog_OversizedLinesRejected()`.
- **Test and verify:** the same `mvn test` and `mvn metaobjects:verify` flags as Java.

### C#

- **Provider (`vocabulary/ConstantsProvider.cs`):** implement `IMetaDataTypeProvider` with
  `Dependencies => ["metaobjects-core-types", "metaobjects-requirements"]`. Register each
  `constant.*` `TypeDefinition`, extend `("metadata", "root")` with
  `new ChildRule("constant", "*", "*")`, and extend `("requirement", "functional")` and
  `("requirement", "architectural")` with
  `new AttrSchema("dependsOnValue", "string", Required: false, IsArray: true, Ref: new ReferenceFacet("constant"))`.
- **Settings:**
  - `.metaobjects/config.json`:

```json
{
  "schema_version": 1,
  "csharp": {
    "providers": [
      {
        "assembly": "vocabulary/bin/Debug/net8.0/App.Vocabulary.dll",
        "type": "App.Vocabulary.ConstantsProvider"
      }
    ]
  }
}
```

  - `codegen/Generators.cs`:

```csharp
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Core.Requirement;

public static class Generators
{
    public static IReadOnlyList<IGenerator> All { get; } =
    [
        new Codegen.Generators.ConstantsGenerator(),
        new RequirementTestsGenerator
        {
            OutDir = "tests/App.Tests/Generated",
            TestNamespace = "App.Tests.Requirements",
            WitnessClass = "App.Tests.RequirementWitnesses",
            Grain = RequirementTestGrain.Concern,
            WarnUncovered = false,
        },
    ];

    // codegen/Program.cs (written by `dotnet meta init`) passes this to every run.
    public static GenConfig Configure(GenConfig config) => config;
}
```

- **Files written:** your `IGenerator` writes e.g. `Constants/RunlogConstants.g.cs`:

```csharp
namespace App.Constants;

public static class RunlogConstants
{
    public const int MaxEventLineBytes = 4096;
}
```

  `RequirementTestsGenerator` writes `Requirements_runlog_Witnesses.g.cs` and
  `Requirements_runlog_Tests.g.cs` in `OutDir`. Implement each witness interface member
  explicitly (`void Requirements_runlog_Witnesses.req_runlog_EventLog_OversizedLinesRejected()`).
- **Test and verify:** add `JunitXml.TestLogger` to your test project, then run:

```sh
dotnet test --logger "junit;LogFilePath=junit.xml"
dotnet meta verify --requirement-results junit.xml --require-verified
```

### Rust

- **Provider and current CLI limit:** the `metaobjects` crate supports custom providers and
  `ref` facets programmatically through `Provider::new(...)`, `apply_provider_definition`, and
  `compose_registry`. However, `cargo meta gen` and `cargo meta verify` currently load only
  `default_registry()`, and `metaobjects.config.json` accepts only the `"generators"` key —
  there is no CLI provider configuration in Rust yet. Models using built-in vocabulary run the
  full `requirement-tests` and `--requirement-results` flow through `cargo meta`; models with a
  custom `constant` provider run through a Rust harness calling `compose_registry`, `Loader`,
  and `check_requirements`.
- **Settings (`metaobjects.config.json`):**

```json
{
  "generators": [
    {
      "name": "requirement-tests",
      "options": {
        "grain": "concern",
        "warnUncovered": false,
        "witness": {
          "type": "app_witnesses::Witnesses",
          "path": "../../witnesses",
          "crate": "app-witnesses"
        }
      }
    }
  ]
}
```

- **Files written:** an owned `codegen/` crate implementing `metaobjects_codegen::Generator`
  writes e.g. `runlog_constants/src/lib.rs`:

```rust
pub const MAX_EVENT_LINE_BYTES: i32 = 4096;
```

  `requirement-tests` writes the `meta_requirement_tests/` crate (`Cargo.toml`, `src/lib.rs`
  with the `RequirementWitnesses` trait, and `tests/runlog_requirements.rs` with top-level
  `#[test] fn req_runlog_EventLog_OversizedLinesRejected()`).
- **Test and verify:** produce JUnit XML with `cargo-nextest` (with `[profile.ci.junit]` in
  `.config/nextest.toml`) or `cargo2junit`, then run:

```sh
cargo nextest run --profile ci
cargo meta verify --requirement-results target/nextest/ci/junit.xml --require-verified
```

## See also

- [Capability requirements](../features/requirements.md) — statuses, levels, `--requirement-results`, and `requirement-tests`
- [Extending MetaObjects with providers](../features/extending-with-providers.md) — provider contract, composition rules, and wiring in each language
- [Write your own generator](write-your-own-generator.md) — authoring and drift-gating custom generators
- [Provider definition files and the reference facet](../../spec/metamodel-definitions.md#the-reference-facet) — full `ref` facet reference
