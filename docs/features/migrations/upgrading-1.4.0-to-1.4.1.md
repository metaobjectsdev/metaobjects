# Upgrading from 1.4.0 to 1.4.1

This is the one page for moving a project from `1.4.0` to `1.4.1` (npm, PyPI, NuGet and crates.io
`1.4.1`; Maven Central `8.4.0` to `8.4.1`). It lists the steps in order, then every change that can
need action from you, each with the message or behavior you see, who it concerns and the fix.

`metamodelVersion` stays `1.4`, so a model that loads on `1.4.0` needs no new words. If your project
is still on `1.3.x`, follow [Upgrading from 1.3 to 1.4](upgrading-1.3-to-1.4.md) first.

## Before you start

- **Upgrade every language of the project together.** They share one model and one
  `.metaobjects/config.json`.
- **The deploy packs have their own versions.** The published packs accept core `1.4.0` and later
  `1.x` versions, so this upgrade does not need a new pack.
- **Commit first.** Every step below shows its effect as a diff.

## The steps

1. **Change the version of every MetaObjects package together:** all `@metaobjectsdev/*` packages,
   `metaobjects` (PyPI), `MetaObjects*` (NuGet) and the `metaobjects*` crates to `1.4.1`;
   `com.metaobjects:*` and `metaobjects-maven-plugin` to `8.4.1`. Install again and check the
   versions you got.
2. **Refresh the guides for coding agents:** `meta init --docs-only --refresh-docs`, or the
   `agent-docs` command of your language (`metaobjects agent-docs`, `dotnet meta agent-docs`,
   `mvn metaobjects:agent-docs`, `cargo meta agent-docs`).
3. **Check the model and the templates:** `meta verify`, `metaobjects verify`, `dotnet meta verify`,
   `mvn metaobjects:verify` or `cargo meta verify`. Generated files can be out of date at this point;
   step 5 corrects that.
4. **Update the generators you own.** Eject a copy again with `--force` (`-Dforce=true` in Maven) if
   you want its changes, and make your own edits again. A copy you leave alone keeps its old output.
5. **Generate again:** `meta gen`, `metaobjects gen`, `dotnet meta gen`, `mvn metaobjects:generate`
   or `cargo meta gen`. Read the diff.
6. **Run `meta migrate`** if you use the `ai` library. Read the change before you apply it.
7. **Build, run your tests, and run `verify` with `--codegen`** (Maven: `mvn metaobjects:verify`).

## All languages

### Templates print only fields of the data

**Message:** the render stops with `ERR_VAR_NOT_ON_PAYLOAD`, and for a Mustache template it gives the
name too. `verify` names a method call in a Jinja template. A section or an `{% if %}` over a name
that is not a field is false, without a message.

**Who it concerns:** projects with a Mustache or Jinja template that calls a method, or that reads
something a value has in the programming language but your data does not declare.

**Fix:**

| In the template | Write instead |
|---|---|
| `{{ name.upper() }}` (Jinja) | `{{ name \| upper }}` |
| `{% for k, v in user.items() %}` (Jinja) | `{% for k, v in user \| dictsort %}`, which sorts by key |
| the length of a text, `{{name.length}}` | pass the number as a field of its own, for example `nameLength` |
| one character of a text by its position | pass the character as a field of its own |
| the size of a list under another name, such as `tags.size` or `tags.Count` | `tags.length` |

A list keeps its items and its `length`. Any other value you compute goes into the data as a field.
A filter or test in a Jinja template must be a registered one. The full rule is in
[Templates and payloads](../templates-and-payloads.md#a-template-name-must-be-a-field-of-the-data).

### Metadata files need the metadata root

**Message:** `ERR_ROOT_NOT_METADATA`, with the file, the key it found first and the smallest valid
opening: `missing top-level "metadata:" wrapper — found "object.entity" at the top level instead.`

**Who it concerns:** projects with a model file that starts with a declaration. Python and Rust
loaded such a file without a message. The other languages already stopped, with a less clear error.

**Fix:** start a YAML file with `metadata:` and put the declarations under `children:`. Start a JSON
file with `metadata.root` and put them in its `children`.

### The AI library has a new cost column

**Message:** `meta verify --db` shows a missing column `cost_micros`, and a write to the table fails
because the column does not exist.

**Who it concerns:** projects that use `ai/db`, or an entity of their own that extends
`metaobjects::ai::LlmCallBase`.

**Fix:** run `meta migrate` and apply the new column before the new version records a call. It can be
empty, so old rows stay as they are. Add up `costMicros` (millionths of a US dollar) for totals; old
rows have only `costMinor`. If you give the recorder both values and they do not agree, it refuses
the call: give it `costMicros` alone.

### An API you only call gets no server routes

**Message:** `Skipping routes and service for call-only API "<name>": declared in an imported or
library package, called via grant.api, and not in any own app's @provides.`

**Who it concerns:** projects that import an `api.operational` from a dependency or a library and
reach it through `grant.api`. The next `gen` removes the routes and services it wrote for that API
before. The client is still written.

**Fix:** nothing, if you only call the API. If your application serves it, name the API in `@provides`
of your `app`. An owned copy of `service`, `service-routes` or `service-routes-hono` (TypeScript)
keeps writing these files until you eject it again.

### More names files

**Message:** new files in the diff after `gen`: a names file for objects that had none, and a
`<System>Resources` file for each system. If two names would become one constant, `gen` stops and
names both. If a new file would take the name of another file, `gen` leaves it out with a warning.

**Who it concerns:** projects that run `names` or `rules-names`.

**Fix:** commit the new files. Rename one of the two names if `gen` stops. Eject an owned copy of
either generator again to get the new names.

### Public types with new fields

**Message:** your own code stops compiling: in Rust `missing field` (`E0063`), or `E0061` for the
function below; in TypeScript `Property '...' is missing in type`.

**Who it concerns:** code that creates one of these values itself, such as a generator of your own or
a test. Code that only reads them, and generated code, needs no change.

**Fix:**

- **Rust:** add the new field.
  - `metaobjects::rules_names::RulesNamesOperation` has `api: String`, the full name of the API that
    declares the operation: `api: "acme::shipping::Shipping".to_string()`.
  - `metaobjects::rules_names::SystemJobSchedule` has `full_name: String`, the address of the job:
    `full_name: "acme::shipping::Warehouse.nightlyExport".to_string()`.
  - `metaobjects_codegen::layers::rules::RulesCrate` has `resources: Vec<SystemResourcesNames>`. Write
    `resources: Vec::new()` if there are none. The function `crate_of` in the same module takes the
    resource groups as a new last argument: pass `Vec::new()` if there are none.
- **Java:** the 1.4.0 constructor of `LlmCallInput` still works; only a record pattern that lists every
  component needs the new `costMicros`, after `costMinor`. A record pattern on
  `SpringNamesGenerator.Member`, in your own subclass, needs the new last part, `doc`.
- **C#:** nothing, unless your own subclass of `NamesGenerator` takes a `Member` apart by position. Add
  the new last part, `Doc`.
- **Kotlin and Python:** nothing. The new fields come last and have a default.
- **TypeScript:** add the new member. In `@metaobjectsdev/codegen-ts`, `ObjectNames` has `fullName`,
  `DialectModule` has `extraConfigValue` and `NormalizedMetaobjectsGenConfig` has `splitFormLibrary`.
  In `@metaobjectsdev/codegen-ts/engine`, `RulesNamesOperation` has `api` and `SystemJobSchedule` has
  `fullName`. In `@metaobjectsdev/runtime-web`, `MemoryAddressAdapter` has the method `forward()`.
  In `@metaobjectsdev/react`, `WholeEntityFormResult` has `guided`, `problems`, `problemsTitle`,
  `control`, `fieldProps`, `testId`, `optionalMark` and `cancelLabel`.

### Warnings for features your language does not have

**Message:** `... is not available in <language>` or `... is only partly available in <language>`,
with the languages where it works, what to do instead and a link.

**Who it concerns:** projects with a setting or a model word that had no effect in their language
before, and gave no message.

**Fix:** remove the setting, or do what the message proposes. The warning does not stop the build.
All gaps are on the [language differences page](../language-differences.md).

## TypeScript

### Routes of an entity hierarchy take the options of every entity

**Message:** changed `hiddenColumns`, `decimalColumns` and `writeDeniedColumns` in the diff after
`meta gen`.

**Who it concerns:** projects with an entity that has `@discriminator`. The generated Hono routes of
the base entity, the routes and services of each subtype, and a many-to-many route that answers a
subtype now use the column options of the base and every subtype.

**Fix:** run `meta gen`. Eject an owned copy of `routes`, `routes-hono`, `service`, `service-routes`
or `service-routes-hono` again. Update a test that expects the old set of columns.

### Optional fields of a command input can be null

**Message:** in the diff, `operations.contract.ts` uses `<Input>InsertWithNullsSchema`, and the
OpenAPI document and the JSON schema give such a field as `["<type>", "null"]`. Your own service body
can get a type error, because the field can now be `null`.

**Who it concerns:** projects with an `operation.command` whose input object has optional fields.

**Fix:** handle `null` in the body of the command as "the person emptied this field". An absent field
still means "not sent".

### The row check refuses more wrong values

**Message:** `'status' must be one of: DRAFT, PUBLISHED`, `'count' must be a whole number (got 1.5)`,
or a message that the value must be a date, a time or a timestamp. The type messages now start with
the field: `'count' must be a number`, where they said `expected number`.

**Who it concerns:** projects that write through `ObjectManager` or call `runValidators` from
`@metaobjectsdev/runtime-ts`. The generated schemas already refused these values.

**Fix:** correct the value before the write. Update code and tests that match the old text.

### An owned copy of requirement-tests

**Message:** `meta verify --codegen` names a requirement test that you filled in as a hand edit.

**Who it concerns:** projects that ejected `requirement-tests` on `1.4.0` and have
`"verify": { "handEdits": "fail" }` in `.metaobjects/config.json`.

**Fix:** add `generator.handFilled = true;` to your copy, before it returns the generator, or eject it
again. The packaged generator needs nothing.

### Forms with a component map

**Message:** a generated form that did not compile on `1.4.0` is now written as a guided form.

**Who it concerns:** projects that pass `componentMap` to `formFile()` and have view groups in the
model, or make a form from the input of an operation.

**Fix:** nothing, if you want the guided form. Set `guided: false` to turn it off. Other forms keep
the text they had.

### Files of the timers library

**Message:** `meta gen` removes `metaobjects/timers/service/*` and `metaobjects/timers/transport/*`.
An owned copy of `service`, `service-routes` or `service-routes-hono` keeps writing them until you
eject it again.

**Who it concerns:** projects with `"timers"` in `libraries`. Nothing used these files: `GET /timers`
comes from `@metaobjectsdev/runtime-ts`.

**Fix:** remove an import of one of these files, if you wrote one.

## Java and Kotlin: libraries from config.json

**Message:** the build stops with `ERR_UNKNOWN_LIBRARY`: `<file> names unknown package(s) [...];
available: [...]`. Or the model has objects of a library that it did not have before.

**Who it concerns:** projects with a `libraries` list in `.metaobjects/config.json`. The Maven plugin
ignored this list before. It now adds it to `<loader><libraries>` in `pom.xml`.

**Fix:** correct a name that is not in the list of available ones. Remove a library you do not want in
the Java or Kotlin build. Then read what `mvn metaobjects:generate` adds.

## C#

- **Many-to-many with a key of several columns.** `M2MResolver.RelateAsync` throws
  `InvalidOperationException` when it gets one value for such a key: `... Pass the whole key as a
  dictionary of field -> value.` Pass the dictionary. A key of one column works as before.
- **A `null` field in a Mustache template.** In a section or a list item, a field that is present and
  `null` now prints nothing. Before, C# printed the field of the same name from the data around it.
  The other languages already worked this way. If you want the outer value, leave the field out of
  the inner object.

## Python

- **The `jinja` extra needs jinja2 3.1.6 or later.** If your project holds an older version, the
  install stops with a version conflict. Raise your own limit.
- **The `pydantic` extra also installs `email-validator`.** Update your lock file.
- **Renamed members.** A generated member whose name Python or pydantic uses itself now ends with an
  underscore: `from_`, `object_`, `str_`, `model_config_`, and `links_` for `_links`. You see an
  `AttributeError` or an error from your type checker. Use the new name in your code. The name in JSON
  and in the database stays as the model has it.
- **Use pydantic 2.11 or later if you have such a field.** An older version writes the Python name
  (`from_`) into the JSON when you call `model_dump_json()` without `by_alias=True`.

## Rust

- **`field.float` values have their short form.** Generated code writes `0.7` where it wrote
  `0.699999988079071`. Run `cargo meta gen`, which also writes the helper into the generated
  `meta_support` crate. Update a test that compares the long form. `field.double` and
  `field.decimal` do not change.
