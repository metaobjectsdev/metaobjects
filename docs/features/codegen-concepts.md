# Codegen concepts

The durable design ideas behind MetaObjects codegen. Generated code is regenerated output;
the metamodel is the spine. The generators MetaObjects ships are reference helpers you
copy and own, not guarantees — see [Own your codegen](own-your-codegen.md). This guide is the *why* — the tradeoffs and techniques
you reach for when "it works" needs to become "it works at scale, and the next
person (or LLM) can change it safely."

See also: [ADR-0034 (scaffold-and-own)](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md),
[ADR-0020 (codegen tiering)](../../spec/decisions/ADR-0020-codegen-tiering-native-vs-neutral.md),
[ADR-0001 (build-time type binding)](../../spec/decisions/ADR-0001-cross-language-type-binding.md).

---

## 1. Pattern-derivable from metadata is codegen — never hand-code

If the metadata fully describes it (FK references, CRUD, validator chains, type-safe
finders, relations), generate it. The only things you hand-write are what metadata
genuinely *cannot* express (regex from outside the model, business logic, and
*irreducible* SQL views — recursive CTEs, window functions, set ops). This is the
raison d'être; when in doubt, generate. **Most SQL views are not irreducible:** a
derived/aggregate read model is an [`object.projection`](source-kinds.md) whose
`CREATE VIEW` DDL is generated from its `origin.*` children — hand-writing that view
is drift, and because an unmodeled view is *unmanaged*, `meta verify --db` can't
even see it.

## 2. You write the generators you need — and own the ones you copy

The product is the **core** — model, loader, registry, `verify`, `migrate`, render and
extract. On it, **you build the generators your application needs**: an output the model
fully describes and no reference emits (Zod, DTOs, a client, docs)
is a generator you write, not a layer you hand-write and not a feature you wait for
([ADR-0034 Amendment 4](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md#amendment-4-2026-09-26--write-your-own-generator-is-the-primary-path)).
A generator is a name plus a function from the model to files, and `verify --codegen`
gates it with nothing to register. `meta generator new <name>` / `metaobjects generator new <name>` scaffolds a working one on
TypeScript and Python; every port's shape and two worked examples are in
[Write your own generator](../recipes/write-your-own-generator.md).

The library also ships a documented **template library** of reference generators. When one
already emits what you want, import it and run it as shipped; when one is close to what you
need, you copy it into your repo and own it. A single standard template set has never fit
across projects — framework conventions, naming, structure, and business patterns are
per-project. Don't fight a black-box generator; eject the one that is close and own the copy.
Choosing and adapting a starting template is a **human/Claude judgment call**, not a
CLI flag. (See ADR-0034.)

There is no default set to start from, by design (ADR-0034 Amendment 2): `meta init`
scaffolds `codegen/generators/` empty with `generators: []`. `meta gen --list --probe` is
the catalog — every generator, with how many files it would emit for your model — and
`meta eject <name>...` copies the ones you choose from the reference templates into
`codegen/generators/`, printing the import and entry to wire, so `meta gen` runs from
generators you own. `eject` never clobbers a file you already own.

Owning is how you **change** a generator, not a precondition for running one. Every stock
generator also runs as shipped: import its factory from its package (`meta gen --list`
prints the line) and wire it, and an upgrade is how its fixes reach you. The
`@metaobjectsdev/codegen-ts/generators` import of `entityFile` / `queriesFile` /
`routesFile` / `barrel` was removed at 1.0 and **restored in 1.1** (ADR-0034 Amendment 5).
See [Import a stock generator, or own a copy](own-your-codegen.md#import-a-stock-generator-or-own-a-copy-typescript).

## 3. Authoring mechanisms — and their tradeoffs

There is no single right way to author a generator. The menu, and when to reach for
each:

| Mechanism | Speed | Readability of output shape | Travels across ports? | Reach for it when… |
|---|---|---|---|---|
| **Direct code** (TS/Java/C#/Python/Kotlin generator) | **Fastest** | Lower — the output is assembled in code; you don't *see* the shape at a glance | No (port-bound) | You want speed + full programmatic power, and complex logic |
| **Mustache template** | Slower | **Highest** — the output shape is right there in the template; easy to read + review | **Yes** — byte-identical across every port's render engine (two engines ledger a handful of engine-specific cases; [`docs/CONFORMANCE.md`](../CONFORMANCE.md) records them) | The output shape matters more than raw speed; you want one template to serve several languages |
| **Groovy** (JVM) | Slower | Medium | JVM | Scriptable JVM authoring without a compile step |
| **Cross-language** (TS/Python emitting Java/C#) | — | — | Yes | One team authors all generators in their preferred language for any target |

**The core tradeoff:** direct code is *far* faster than a template engine, but a
template is *cleaner to look at* — the generated shape is visible in the template
instead of buried in string assembly. Pick speed (direct) when the logic is gnarly or
the run is hot; pick a template (Mustache) when the shape is what you're iterating on,
or when you want the same output across languages. Mustache is also the natural
cross-language bridge: the render engine is byte-identical in every port (a
handful of engine-specific cases sit on C#'s and Rust's ledgers), so one
template emits identical output anywhere.

## 4. Regeneration strategy — the run skips itself

**Skipping unchanged work is the engine's job now, and it happens before anything
renders:** `gen` keys the run on the loaded model and everything the generators are
built from — content hashes, never timestamps — and a match, with every generated
file still holding the bytes the last run left, renders and writes nothing
([ADR-0064](../../spec/decisions/ADR-0064-skip-codegen-when-nothing-changed.md);
`--force` runs it anyway).

What that leaves a generator author is not a skip to build but a dependency to
declare: a file or directory the generator reads beyond the model and the template
roots goes in `inputs` (the port's equivalent elsewhere), and a generator that cannot
name what it reads sets `cache: false`, which opts its runs out of skipping. An
mtime-based skip built inside a generator is the one thing to avoid: timestamps are
never an input to the key, and such a skip can serve stale output inside a run that
did render.

## 5. Preserving hand edits — one shipped strategy, and two you would build

Change the model or the generator, not the generated file: `verify --codegen` fails on a hand
edit unless a TypeScript project allows them ([the rule](own-your-codegen.md#hand-edits-and-the-hash-manifest-every-port)).
People still edit generated files, so this section is about what happens then. **MetaObjects ships exactly one
of the three strategies below. The other two are patterns you can build with your own
generators — no shipped generator on any port emits a base/extension or a partial
pair, and no write path is write-if-absent.** Treat 2 and 3 as design options for
generators you author, not as behaviour to expect from `meta gen`.

1. **Three-way merge — SHIPPED (TypeScript only).** Edit the generated file in place; a
   snapshot baseline + `git merge-file --diff3` re-applies your edits on every regen.
   It keeps an edit from being lost; it does not make one pass `meta verify`. The
   baseline lives in `.metaobjects/.gen-state/` and its **bodies are gitignored**, so
   on a fresh clone the baseline is rebuilt from the metadata at HEAD; when it cannot be
   (the generators or config changed, or the result does not match the committed hash)
   an edited file is refused rather than merged. C#, Python, Java, Kotlin and Rust refuse rather
   than merge (see [own-your-codegen.md](own-your-codegen.md)). Say which of those you mean whenever you
   say "hand edits survive".
2. **Generated base class + your extension — a pattern, not a feature.** Generate a base
   and hand-write a subclass that overrides what you need. Nothing ships this: there is
   no base/subclass pair in any port's generator set, and no generator emits a
   hand-owned half. If you want it, your generator emits the base and you write the
   subclass by hand, once.

   **The one Java output that looks like this pattern isn't it.** `JavaObjectCodeGenerator`
   (registered as `entity`) does emit `abstract class <Base>` alongside `class <Concrete>
   extends <Base>` when the metadata declares an abstract entity with concrete subtypes —
   but both halves are metadata-derived and **both regenerate on every `mvn
   metaobjects:generate` run**; nobody hand-writes the subclass, so it is not a
   hand-owned extension and carries no write-once semantics. It is also off the
   documented mainline: the showcase and `docs/ports/java.md` wire `SpringDtoGenerator`'s
   `<Entity>Dto` record for the entity shape, not this generator. **Kotlin does not
   produce the shape at all by default** — `KotlinEntityGenerator` emits one flat data
   class per concrete entity, and abstract entities are simply skipped. Its opt-in
   `emitAbstractShapes` argument (default `false`) does not create an inheritance pair
   even when enabled: it emits a standalone Kotlin `interface` for the abstract parent,
   with no `implements`/`extends` link back to the concrete data class. Write-once
   semantics of any kind live one layer up, in generator *scaffolding* (`meta init`,
   `meta eject`) — never in generated output on any port.
3. **Partials — a pattern, not a feature.** Where the language supports it (C# `partial`
   classes are the clean case), generate one partial and own another. The C# generators
   emit no `partial` types today, so this is something you would add.

## 6. The extension + git pattern (if you build strategy 2 or 3)

Nothing below is implemented by MetaObjects — it is the **git layout** that makes a
base/extension split pleasant if you author one:

- **The extension** (the subclass / your-side partial you edit): generate it **once**,
  **commit it**, and from then on it's yours. Your generator has to make that "once" real
  — `runGen` accepts a `skip-existing` merge strategy for exactly this shape, but no CLI
  flag selects it, so it is reachable only from a programmatic caller.
- **The base class** (the regenerated half): emit it into a **separate directory** and
  **gitignore it**. It's regenerated on every build, never reviewed, never committed.

This cleanly separates *owned + edited* (committed, stable, in review) from
*regenerated* (gitignored, invisible). You get full regeneration of the
mechanical half with zero merge noise, and a small hand-owned half that's the only
thing in git and the only thing anyone reads.

## 7. Safety: never clobbering hand edits

The backstop under every strategy above is that the generator will not silently eat your
work. **Every port decides from the committed hash manifest. The `@generated` header is not
the decision, except on Java and Kotlin for a file the manifest has no record of:**

- **TypeScript** decides from `.metaobjects/.gen-state/` — the snapshot body if this
  machine has one (three-way merge), otherwise the committed `.hashes/` (byte-for-byte
  what we wrote ⇒ overwrite; edited ⇒ merged when the last output can be rebuilt from HEAD;
  anything else ⇒ refused, path named, exit 1). The
  `@generated` header is emitted for human readers and **the write decision never reads
  it**. Deleting it does not take ownership of a file — it changes the content, so the
  hash stops matching and the file is refused like any other edit.
- **C# and Python** decide the same way — from the committed `.hashes/` — and refuse
  rather than merge, since neither keeps a snapshot body to merge against. Their headers
  (`<auto-generated/>` and `@generated by metaobjects`) are informational too **whenever a
  gen-state directory is in play, which is every CLI run**. One caller can reach the
  exception: an *embedder* driving the C# `CodegenRunner` or Python's `decide_and_write`
  directly and supplying no gen-state directory. With no state to reason from there is no
  hash to compare, so both fall back to a marker rule — overwrite a file carrying the
  marker, refuse one without it — and in that mode the header IS load-bearing, in both
  directions. Neither `dotnet meta gen` nor `metaobjects gen` can put you there: both
  always supply the directory. If you embed either runner, supply one too.
- **Java and Kotlin** decide from the same committed manifest, and their refusal is a
  warning, not a build failure. The full rule is in
  [own-your-codegen.md](own-your-codegen.md#hand-edits-and-the-hash-manifest-every-port).

**Emitted text is checked before anything is written or compared**, in `gen` and in every
`verify` mode that runs codegen. A failure names the file. In TypeScript, Python and Rust the
run then writes none of its files. C#, Java and Kotlin check file by file, so the refused file is
not written:

- **Every port** refuses output that carries `[object Object]`, an object turned into text
  (`ERR_GEN_STRINGIFIED_OBJECT`). The exact quoted literal `"[object Object]"` is allowed, and
  so is any output when a string value in the model carries the marker itself.
- **TypeScript** (the `meta` CLI) refuses a `.ts`, `.tsx`, `.mts` or `.cts` file that does not
  parse (declaration files are not checked). It does not type-check. A caller of `runGen()` gets
  this check only when it passes `checkEmitted`.
- **Python** refuses a `.py` file that does not compile.

## 8. Bind metadata → native types at build time, never runtime reflection

Resolving an object's native class/module from its FQN happens in **generated code**
(static imports for data-oriented ports; an FQN-keyed registry for OO ports), never via
`Class.forName` / `Type.GetType` / `importlib`. Runtime reflection is impossible in TS
and breaks under GraalVM native-image / .NET AOT. (ADR-0001.)

## 9. Tiering: idiomatic-per-port vs language-neutral-shared

Keep native code generators **per-port and idiomatic** (Drizzle/Zod for TS, EF Core for
C#, Spring for Java/Kotlin, Pydantic for Python) — collapsing them to one generic
emitter is the OpenAPI-Generator trap. Keep language-*neutral* artifacts (migrations,
docs, [OpenAPI and JSON Schema](contract-emitters.md)) as **one shared engine**. The test: does the output depend
on the implementation language? If yes, it's per-port; if no, it's shared. (ADR-0020.)

## 10. Codegen scopes — object, package, app

MetaObjects codegen has been object-centric (one artifact per MetaObject), but
generation has three natural scopes, and all three are legitimate first-class
patterns. **The scope *is* the walk** — what the generator iterates over:

| Scope | Walks | Emits | Examples |
|---|---|---|---|
| **Object** | each MetaObject | one artifact per object | entity, queries, routes, DTO, repository |
| **Package** | each package (objects grouped by package) | one artifact per package | a service-layer module, a package barrel/index, a package-scoped registry or config |
| **App** | the whole model once | one artifact for the app | a shared component, an app-wide config (e.g. a Spring `@Configuration`), a global object/binding registry, the overall barrel, a whole-model diagram |

**Lineage (the Java predecessor).** App-level generation was first-class there —
`SingleFileDirectGeneratorBase` (one whole-model PlantUML diagram), or overriding
`execute(loader)` to emit a single app config (`KotlinSpringConfigGenerator`), or the
`getFinalWriter()` hook (per-object files *plus* one final app file). Package-level
was *not* first-class even there — it was done ad-hoc, grouping by `getPackage()`
inside a generator's `execute()` (the FR-019 shared-enum aggregation). The newest,
cleanest shape is the cross-port `TemplateGenerator`'s caller-supplied **`walk`
function**: the walk returns the units to render, so per-object / per-package /
whole-model are just different walks.

**The model to expose.** Three scope helpers, so the scope is declared, not buried in
custom iteration:

- **`perEntity(fn)`** — object scope. Runs `fn` once per matched object.
- **`perPackage(fn)`** — package scope: group matching objects by package (packages
  ascending, objects keeping `ctx.entities` order), run `fn` once per package. Groups
  by `effectivePackage` so objects with a bare FQN (FR5d) still bucket correctly.
- **`perModel(fn)`** — app scope: run once over all matching objects. (`oncePerRun`
  is kept as a soft-deprecated alias — "run" is ambiguous under multi-target output;
  `perModel` names the data scope.)

**`meta gen <Entity>` narrows what is written, never what a whole-model file sees.** `ctx.entities`
is the whole model in scope (after the project's `scope`), even when the run names some entities.
`ctx.selected` is the predicate for the named ones; it is absent when every object is selected.
`perEntity` applies it. A file rendered from the whole model (a barrel, an index, a shared schema)
reads `ctx.entities`, so it is the same on a narrowed run as on a full one. A generator that loops
over `ctx.entities` itself must apply `ctx.selected` (TypeScript: `ctx.selected?.(o) ?? true`;
Python: `ctx.is_selected(o)`), or set `sourceNode` on each per-object file, which lets the runner
drop the files of objects the run did not name.

A generator picks its scope by which helper it composes — the same way it picks
object vs model today. Reference templates and the guidance call out the scope each
generator is for, so "I need a per-package service layer" maps to a clear
pattern instead of hand-rolled grouping.

### Declarative template scopes

A `templateGenerator` can take the scope walk declaratively instead of a hand-written
`walk` — pass `scope` (`"perEntity" | "perPackage" | "perModel"`; TypeScript also
takes the docs-view scopes, below) plus an `outputPattern`, and the generator derives the neutral template data dict per unit and
names each file via the pattern. `walk` and `scope` are mutually exclusive — provide
exactly one. The `outputPattern` placeholders are `{name}`, `{Name}`, and `{package}`
(an unknown placeholder throws); `{package}` resolves through `effectivePackage` and
renders `::`-separated segments as nested path directories.

In TypeScript this call goes in `metaobjects.config.ts`'s `generators: [...]` array,
like any other generator — there is no `--template-spec` flag on `meta gen`, because the
config already takes generator values and keeping the declaration there is what keeps
`meta verify --codegen` regenerating WITH it. Worked example, plus how to reuse a
CLI-port JSON spec: [the TypeScript port page](../ports/typescript.md#declarative-template-codegen-mustache).

```ts
templateGenerator({
  name: "entity-doc",
  scope: "perEntity",
  outputPattern: "{package}/{Name}.md",
  template: "entity-doc",
});
```

#### Templates over the docs view (TypeScript)

A template can also read the **docs view** ([docs-view.md](docs-view.md)): every top-level
node of every type, its effective attributes, members, references both ways, the
requirements that claim it, and the requirement tree. Documentation is then ordinary
template codegen, configured like any other entry. Two scopes walk it:

- **`perNode`**: one file per top-level node of any type, filtered with `match`: a
  pattern `"<type>.<subType>"`, `"<type>.*"` or `"*"` (the default), or a list of them.
  `"*"` skips requirement nodes, because `perRequirement` owns their pages; a pattern that
  names the requirement type (`"requirement.*"`) still selects them.
- **`perRequirement`**: one file per requirement at any depth, filtered the same way
  (`"requirement.functional"`).

`perModel` and `perPackage` read the view when the entry says `data: "docsView"`;
without it they keep the per-entity dictionary above, so an existing spec is unchanged.
A docs-view page's data is the whole view, plus the unit (`node`, `requirement` or
`package`) and `root`, the way from the page back to the site root. `{path}` in the
`outputPattern` is the page the view gives a node or requirement, so a link is
`<a href="{{root}}{{path}}">` and lands whichever page it is written from.

Three more keys build a site:

- **`subDir`**: the directory under the target the output paths, and `root`, are
  relative to.
- **`assets`**: `{ "from": "<dir>" }` copies every file under a project directory into
  `subDir`, at its path relative to `from`. Text files only; a file that is not UTF-8 is
  refused.
- **`linkCheck: true`** (with `format: "html"`): once the whole run has rendered, every
  relative link in the entry's pages must name a file the run wrote (or one already on
  disk, unless it is a generated file a full run no longer produces and so deletes) and,
  with `#anchor`, an element with that `id`. A link that lands on nothing fails
  the run, naming the page and the link, and nothing is written.

```json
{ "generators": [
  { "name": "site-index", "template": "index", "scope": "perModel", "data": "docsView", "subDir": "site",
    "outputPattern": "index.html", "format": "html", "assets": { "from": "site-assets" } },
  { "name": "site-objects", "template": "object", "scope": "perNode", "match": "object.*", "subDir": "site",
    "outputPattern": "{path}", "format": "html", "linkCheck": true },
  { "name": "site-requirements", "template": "requirement", "scope": "perRequirement", "subDir": "site",
    "outputPattern": "{path}", "format": "html", "linkCheck": true }
] }
```

The view is built from the model the run loaded, the requirement ledger `meta gen`
computed and the files and routes the rest of the run produced, so an entry that reads it
runs after the other generators. Templates should stay inside the subset every port's
engine renders alike: the view supplies counts and booleans, so a template never needs
`.length`, a number's truth or a dotted name shadowed inside a loop. TypeScript runs these
scopes today, gated by `fixtures/template-codegen-conformance/docs-view/`; the other ports
take them on with their own docs view. The model explorer (`docsSiteFile()`) is not built
this way yet.

The same declarative surface is available on the **JVM (Java + Kotlin)** via
`TemplateScopeGenerator` (`com.metaobjects.generator.template`), a Maven-wirable
generator over the byte-equivalent render engine. Wire it as a standard
`<generator>` in `pom.xml` with `<template>`, `<scope>`, `<outputPattern>`,
optional `<format>` (default `text`), and `<templatesDir>` args — no hand-written
walk class. The three scope walks, the neutral data dict, and the output-pattern
grammar are gated byte-identical against the same
`fixtures/template-codegen-conformance/` corpus the TS port passes, so a template
renders identically on either side. This is where **Kotlin** gains a template
generator (it reuses the shared JVM engine — no KotlinPoet involvement).

The **CLI-port surface** (Python and C#) exposes the same declarative
walk through a JSON **template-spec** instead of code/XML wiring — the cross-port
contract shape (`{"generators": [{ name, template, scope, outputPattern, format? }]}`,
JSON-schema'd beside the TS port at
`codegen-ts/src/template-codegen/template-spec.schema.json`). In Python it is declared on
the target its output belongs in (`templateSpec: spec.json` in `metaobjects.config.yaml`,
run with `metaobjects gen --templates <dir>`); in C# it is an entry in `codegen/Generators.cs`
(`new MetaObjects.Codegen.TemplateCodegen.TemplateSpecGenerator { Spec = "spec.json",
TemplateRoot = "templates" }`). Either way the spec is part of the declared generator list
(ADR-0034 Amendment 9), resolving template refs under the templates root (`--templates` in
Python, `TemplateRoot` in C#; default `prompts/` when it exists, else `templates`). `scope` must be one of
`perEntity`/`perPackage`/`perModel` and `format` (when present) one of the
registered escaper formats; a `target` field is **rejected** (the CLI ports have no
output-target concept). The same neutral data dict, output-pattern grammar, and
conformance corpus apply, so a spec renders byte-identically across ports. The standard
write path decides from the hash manifest, not the header (section 7), so a template need
not emit the `@generated` marker. The JVM's `TemplateScopeGenerator` is recorded in the same
manifest (see [own-your-codegen.md](own-your-codegen.md#hand-edits-and-the-hash-manifest-every-port)).

**The spec is declared, never discovered.** Through 1.0 both CLI ports also read a
`--template-spec` flag or a project-root `template-spec.json` on their own. Since 1.1.0 a spec
runs only where the generator list declares it, so `verify --codegen` regenerates exactly what
`gen` wrote. A run that still finds the conventional `template-spec.json` with nothing
declaring a spec, or the C# `--template-spec` flag, fails before writing anything and names the
migration section. The ports with a code seam (TypeScript, JVM) declare template generators in
the build config the gate already re-runs, which is the same guarantee.
