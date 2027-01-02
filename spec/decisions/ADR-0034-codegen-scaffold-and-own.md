# ADR-0034: Codegen is scaffold-and-own — the library ships the engine; templates are copied into the consumer repo

## Status

Proposed (2026-06-28). Design: `docs/superpowers/specs/2026-06-28-codegen-scaffold-and-own-design.md`.
Reframes the codegen adoption model; does not change the metamodel or the wire/conformance contracts.

## Context

The library ships built-in generators (`entityFile`, `queriesFile`, `routesFile`,
`formFile`, …) that consumers import from `@metaobjectsdev/codegen-ts/generators`
and wire in `metaobjects.config.ts`; `meta init` scaffolds the *config* but not the
generators. The implicit model is "consume our templates; customize when needed."

Two observations falsify that model:

1. **Empirically, nearly every downstream project copies the generators to customize
   them** — the same pattern held in the predecessor Java-only tool. A single
   standard template set that fits across projects has never worked; framework
   conventions, naming, structure, and business patterns are per-project. The
   "OOTB templates that fit everyone" promise is one adopters routinely abandon.
2. **It contradicts the project's own stated philosophy** — "the metamodel is the
   durable spine; generated code is the disposable artifact; templates are
   user-owned plain TS." The docs teach import-the-black-box; the philosophy says
   own-your-output. The docs are wrong, not the philosophy.

This also drives measured **adoption friction**: an AI agent (a primary audience)
customizes the codegen almost always, and discovering mid-build that it must *fork
the package* — or hand-edit generated output and fight three-way merge — is exactly
the friction that suppresses adoption. The proven prior art is **shadcn/ui**: "not a
component library — code you copy into your project and own."

## Decision

1. **Split the engine from the templates.** The library's public, versioned API is
   the **engine + primitives**: the `Generator` interface, `runGen`, `perEntity` /
   `oncePerRun`, `RenderContext`, the metadata loader, and the render/naming/
   column-mapper helpers. The **templates** — the emit logic for entity/queries/
   routes/form/grid/hooks — are **not** a public import; they are reference scaffold
   source.

2. **Scaffold-and-own is the default and only taught path — driven by human/Claude
   judgment, not a CLI.** Choosing and adapting starting templates is a judgment call
   over infinite per-project variation; it cannot be captured in CLI flags. The
   intelligence lives in **a documented, growing template library** (each template
   self-describes *"use when / emits / customize / composes-with"*) and in
   **guidance** (the `metaobjects-codegen` skill + agent-context teach the decision
   framework: read the project → pick/compose → copy → wire → customize). The actor —
   a human or Claude — does the copy + config wiring with plain file operations. A
   copied generator imports the *primitives* from the package but **owns the emit
   logic** (this was the intent, not yet what every generator shipped: see Amendment 8).
   Tooling stays minimal: `meta init` scaffolds a sensible default generator
   set + local-import config for a running start; it does **not** interview the
   project or select templates. **Adding a new template is adding a documented
   file, never a CLI change.**

3. **"Force" by making generators scaffold-only — there is no black-box to fight.**
   The generator emit logic is removed from the public package surface; you cannot
   `import { entityFile } from "@metaobjectsdev/codegen-ts/generators"`. The
   reference generators remain in-repo as the scaffold source and the
   conformance-gated reference.

4. **Conformance gates the reference templates, not consumer forks.** The scaffolded
   reference templates stay byte-gated by the codegen conformance corpus (they must
   be correct). A consumer's owned fork is theirs and ungated. The
   engine + primitives stay strictly versioned and tested.

5. **Authoring is a menu — all options exposed, not one mechanism per port.** Owning
   your codegen can be: **native code generators** (compose/extend the generator
   classes — the model the Java tool was already built on; with `SpringNaming` /
   `CSharpNaming` / `appliesTo` / protected emit seams), **Mustache templates**
   (data-driven, cross-port byte-identical — already shipped via `codegen-mustache` /
   `MetaObjects.Render`), **Groovy** scripting on the JVM, or **cross-language
   generation** (a TS/Python generator emitting Java/C#/Kotlin, since the metamodel
   loader *and* render engine exist in every port). The library ships reference
   templates in each form; the consumer/Claude picks. Native classes are
   port-bound; Mustache and cross-language travel. This dissolves the "compiled ports
   are awkward to copy" concern — Mustache and cross-language give clean, owned,
   portable options alongside extend-the-class.

6. **Upstream improvements reach owned forks via diff/update**, reusing the existing
   three-way merge the library already ships for generated files: `meta codegen
   diff` / `update` reconcile an owned generator against the current reference,
   tracking the reference version the fork was copied from.

## Consequences

- The product boundary becomes honest: **the metamodel + the engine are the
  product; templates are scaffolding.** Marketing/docs/skills reposition from
  "use our generators" to "own your generators."
- First-run still works (init scaffolds defaults), so the pivot costs no quick-start.
- Adoption friction drops: the agent/dev edits owned, in-repo source; no
  fork-mid-build, no merge-fighting.
- Cost is mostly **content, not code**: organizing the generators into a documented
  template library, rewriting the docs/skills/agent-context to teach the decision
  framework, and a thin `meta init` change. The **engine is largely unchanged** — it
  already runs arbitrary consumer generators — so this is a repositioning, not a
  rewrite, and explicitly **not** a CLI build-out.
- New obligations: owned forks don't auto-receive fixes (diff/update mitigates, not
  eliminates); the compiled-port copy story risks feeling inconsistent with TS until
  designed; we must track template provenance (which reference version was copied)
  for update to work.
- TS ships first (cleanest, proves the model); the compiled-port story follows.
- Open: whether to hard-remove the package generator export or deprecate it; the
  exact compiled-port mechanism per language; whether templates live in-package as
  assets or in a dedicated scaffold package. Tracked in the design doc.

## Amendments

### Amendment 1 (FR-040, 2026-08) — `meta eject` is the copy operation, generalised

Decision 2 left the copy to "plain file operations" by a human or Claude, with
`meta init` doing an eager copy of a chosen few. FR-040 made the copy a first-class
command: `meta eject <name>` copies ANY reference template, from any package, at any
time after `init`, reporting the import line to wire and the packages the copied file
needs. The doctrine is unchanged — the adopter owns the file, and `meta gen` runs their
copy — but "adding a template is adding a documented file" now also means it is
reachable by name.

### Amendment 2 (2026-09-13) — codegen is OPT-IN; `init` scaffolds an empty selection

**Superseded:** Decision 2's "`meta init` scaffolds a sensible default generator set +
local-import config for a running start", and the consequence "First-run still works
(init scaffolds defaults), so the pivot costs no quick-start."

**Replaced by:** `meta init` scaffolds the **layout and an empty documented selection**
— `codegen/generators/` (empty), `tsconfig.codegen.json`, and a config whose
`generators: []` carries a comment pointing at the catalog. `meta eject <name>...`
(Amendment 1, now taking many names) is the copy door. The catalog is the composed
stable-name registry behind `meta gen --list`, with `--probe` reporting how many files
each generator would emit for the adopter's own model. C# and Python dropped their
default suites in the same change; Java never had one.

**Why.** A default suite is a selection decision hard-coded into the CLI, and Decision 2
already ruled that such decisions "cannot be captured in CLI flags" because they are
judgment over infinite per-project variation. It then made one anyway, for the
first-run case. The consequence was measurable: a new project got five generators, five
dependencies declared for them, and a throwing `src/db.ts` stub to make one of those
generators' emitted import resolve — none of it chosen, and the count was growing.
Deciding what an application needs belongs to whoever is building it; increasingly that
is an LLM in the repo, which is well able to make the call given a truthful catalog and
is badly served by a default that pre-empts it.

**Everything else in ADR-0034 stands** — the engine/template split, scaffold-and-own
ownership, no interview, and "adding a template is adding a documented file,
never a CLI change".

**Compatibility.** This is a PATCH. No existing project changes by one byte: an adopter
already has their owned copies on disk and their selection committed in their own
config, `meta gen` keeps running exactly that list, and re-running `init` never
clobbers a file that exists. `docs/compatibility-policy.md` is narrowed in the same
change — the scaffold-and-own promise is the LAYOUT and the INTERFACES, not which
generators a fresh scaffold happens to wire.

Design: `docs/superpowers/specs/2026-09-12-opt-in-codegen-and-generator-catalog-design.md`.

### Amendment 3 (2026-09-22) — generators are reference helpers; the core is what MetaObjects guarantees

**Clarifies:** Decision 4 ("conformance gates the reference templates … they must be
correct starting points") and the positioning that lists codegen as the first capability.

**Ruling.** MetaObjects has two layers, and only the first is a product promise. *(Amendment 11 changes what the first layer contains, lifts the REST freeze below and replaces the parity ruling below with capability parity.)*

| Layer | What it is | Promise |
|---|---|---|
| **Core** | The metamodel, loader, canonical format and registry; runtime metadata access (the `ObjectManager` and its drivers, not the HTTP adapters that mount it); schema migrations (`meta migrate`); the drift gates (`meta verify`); prompt render and the reply parser | Conformance-gated, identical behaviour in every port that ships it, covered by `docs/compatibility-policy.md`. A defect here is a MetaObjects bug. |
| **Helpers** | Every generator that writes application code into the adopter's repo: routes, controllers, ORM wiring, DTOs, forms, grids, hooks, filter allowlists | Reference helpers. They compile and pass the reference fixtures; the adopter runs them as shipped or copies them with `meta eject` and owns the copy. A defect in the reference is fixed there, and an adopter's copy is theirs to fix. |

The line is a mechanical test: **what the tool guarantees is core; what it writes into
your repo is a helper.** Migrations are written into the repo too, but `meta migrate`
guarantees that its output applies and converges, so it is core. A generated route makes
no such guarantee beyond its own reference fixtures, so it is a helper.

**What changes.**

1. **Conformance splits in two.** The metamodel, registry, YAML, render, extract, verify
   and persistence corpora gate the core. The codegen-compile gate and the generated lane
   of `api-contract-conformance` keep running, but as quality checks on the reference
   templates, not as a promise about any adopter's generated code.
2. **The catalog says so.** `meta gen --list` (and each port's equivalent) labels every
   generator a reference helper and says how to own it.
3. **Positioning follows.** Codegen stays the first of the six pillars — the vocabulary is
   not churned — but it is described as reference generators you own, with a maturity
   label per port.

**What does not change.** The engine, the `Generator` interface, the layout and the
scaffold-and-own contract stay covered by the compatibility policy exactly as before;
generated output already was not. The three-way merge and `.hashes.json` behaviour are
unchanged.

**The condition this depends on.** "Yours to fix" is only true where the adopter can own
the generator. Today only the TypeScript toolchain has `meta eject`. Until C#, the JVM
ports and Python gain an eject command, their generators are labelled **preview** in the
catalog and the docs, and their defects are fixed in the reference as before.

**Why.** From 2026-09-15 to 2026-09-22, 73 of 169 commits were fixes, and most were in
generated application code: one URL-naming rule fixed four times, one 409 envelope fixed
in four ports, TPH × M:N traversal fixed in every port. Every feature times every port
times every target framework was being promised as core. Decision 4 already said the
reference is scaffolding; this amendment stops describing it as anything else.

**Rulings made under this amendment (2026-09-22).**

- **Generated REST templates outside TypeScript are frozen.** The C#, Java, Kotlin and
  Python route/controller generators keep working and keep their quality checks, and
  defects in them are fixed, but they take no new features. They are not deleted: an
  adopter estate runs all five, and the api-contract generated lane checks them. New REST
  surface goes into the TypeScript reference first, and into another port's reference
  only when an adopter of that port needs it.
- **Cross-port parity is not required of helpers.** Where reference generators differ in
  what they emit and nothing observable over the wire differs, the difference is
  documented as a known limit rather than closed in every port. First case: an entity
  navigation for an M:N declared on a TPH subtype is emitted by the Python `entity`
  generator only (`docs/features/relationships.md`).

**Ruling made under this amendment (2026-09-24): runtime metadata access splits at HTTP.**

- **Core:** the metadata-driven runtime. In TypeScript that is `@metaobjectsdev/runtime-ts`'s
  root and `./drivers` entries: `ObjectManager`, the query builder, the validator runner,
  the relation, M:N and TPH resolvers, type coercion and the constraint-error mapping. It
  loads the model at runtime and drives CRUD, queries and validation from it with no
  generated code. The persistence corpus gates it against the same layer in Python
  (`ObjectManager`), Java (OMDB) and Kotlin (Exposed). A defect in it is a MetaObjects bug.
- **Helper:** the HTTP adapters that mount that runtime on a web framework. In TypeScript
  that is the `./fastify`, `./hono` and `./drizzle-fastify` entries. Their only callers
  are the generated route files, which are already helpers, and they carry the same
  framework-specific traps. They stay in the package and keep their tests and the
  api-contract lanes, but they are not a promise. An adopter who ejects the route
  generator owns the call into them and can mount routes by hand instead.
- **Ejecting a helper hands over ALL of its code (follow-through, 2026-09-26; true of the
  runtime helpers and the `routes` composition described here, and made the rule for every
  generator's emit by Amendment 8).** "An adopter
  who ejects the route generator owns the call into them" was half of owning it: the
  output still imported the adapter from the package, so an adapter defect still waited on
  a release. `meta eject routes` / `routes-hono` / `entity` now also copy the adapter
  source their output imports — the transitive closure of relative imports from
  `drizzle-fastify/index.ts`, `hono/index.ts` or `drizzle-fastify/filter-allowlist.ts`,
  verbatim from the package's `src/` — into `codegen/runtime/`, and the ejected generators
  point their emitted imports there (`runtimeImport` overrides; the package name opts back
  in). The routes templates carry the whole route composition rather than calling
  `renderRoutesFile`, byte-gated against the built-in over the api-contract projection,
  write-through, M:N, TPH and jsonb corpora. Core imports (`@metaobjectsdev/metadata`,
  `render`, the reply parser) stay package imports. `meta eject --list` / `meta gen --list`
  mark each copied file identical to or differing from the installed package;
  `meta verify --codegen` never judges it, because `meta gen` never wrote it. The engine's
  built-in generators, and every project that has not ejected, still import the package.
- **The wire contract is the guarantee, not the adapter.** `./fastify` mounts
  `ObjectManager`; `./hono` and `./drizzle-fastify` call Drizzle directly and touch the
  runtime not at all. Either way, the status codes and error bodies a mount must answer with
  are pinned by `api-contract-conformance` in every port. An adapter can be replaced; it
  cannot silently change that contract.


**Correction made under this amendment (2026-09-26): "every generator" is not every
generator.** The ruling above reads as though every TypeScript generator can be copied with
`meta eject`. It could not: the TypeScript ejectable set was the entity/CRUD tier plus the
three UI templates, and every capability-tier generator was package-only. Two things change.

- **The prompt tier now ejects.** `prompt-render`, `output-parser`, `extractor`,
  `output-prompt` and `render-helper` ship reference templates, byte-identity-gated like the
  rest (`codegen-ts/test/reference-byte-identical.test.ts`, over two template corpora). The
  C# and Python ports already ejected their equivalents. What an adopter owns is the thin
  generator — which templates get a module, and where it lands; the module body comes from a
  public `render*` composer, and the render and extract ENGINES it calls stay core.
- **What is still package-only says so.** `callable`, `trace-helper`,
  the `template` primitive, the docs tier (`docs`, `api-docs`, `mermaid-er`) and
  `shared-model` ship no TypeScript reference template. `meta gen --list` marks each
  `package-only`, its JSON row carries `source.kind: "package-only"`, and `meta eject` names
  such an entry as package-only rather than as an unknown name. They remain helpers in the
  sense of this amendment — what they write is not a guarantee — but "copy it and own it" is
  not available for them until a reference template ships. (2026-10-05: `requirement-tests`
  was on this list and has left it. It now ships a reference template holding the generator
  and its default stub renderer in one file, so `meta eject requirement-tests` copies both.)

The "condition this depends on" paragraph above is also out of date: every port now has an
eject command (`docs/features/own-your-codegen.md`, "Per port").

### Amendment 4 (2026-09-26) — write-your-own generator is the primary path

**Ruling (maintainer).** MetaObjects is a solid core — the typed model, loader, registry,
`verify`, `migrate`, prompt render and reply extract — and on that core **adopters build
their own code generators** for whatever they need: OpenAPI, JSON Schema, Zod, DTOs,
clients, docs, anything. The reference generators emit real code you can run as shipped, and are
examples to eject and modify, not the product. Skills, docs and agent context PUSH people and their
coding agents to write a generator whenever they need an output nothing ships, and make
that feel easy.

**Supersedes** the ordering in Decision 2 and Amendments 1–3, which taught ejecting a
reference as the way in. The order is now: **write the generator you need; eject a
reference only when one is already close; hand-write only what the model cannot express.**

**Measured before the ruling was applied (2026-09-26).** A JSON Schema and an OpenAPI 3.1
generator were written from scratch in every port against the public API, wired the
documented way, and run through `gen` and `verify --codegen`. It worked everywhere — the
engine already ran arbitrary generators, and `verify` already gated them with nothing to
register — but each port had obstacles, and most were in the guidance rather than the code:

- **The guidance denied working seams.** The codegen skill and `own-your-codegen.md` said
  C# and Python have "no generator-registration seam" and that a template spec is "the
  whole path". Both have one: Python resolves a `module:symbol` entry in `--generators` /
  `metaobjects.config.yaml`, and C# runs any `IGenerator` listed in an owned
  `codegen/Program.cs`, which `dotnet meta gen` / `verify --codegen` hand off to.
- **The one TypeScript example in the skill did not typecheck** (`filter: (e) => e.isEntity`
  passes a method, always truthy), and `meta gen` loads generators without typechecking, so
  it silently generated for abstract bases. The skill also claimed a custom generator "carries
  the `@generated` header" — the runner adds none.
- **Model-walking answers were internal or scattered.** TypeScript did not export
  `enumValues`, the case helpers or `servedPath`, and had no package-aware `@objectRef`
  resolver; the config's `apiPrefix` reached a generator only through `renderContext`, which
  `GenContext`'s doc told third-party generators they did not need. Python's helpers were
  spread over five internal modules (one private), with the own-only `attr()` as the obvious
  spelling. The JVM had no emit-files base (a generator implemented four SPI methods and
  wrote files itself) and three wrong obvious spellings (`getName()` is the FQN, `isArray()`
  and `getMetaAttr(n, false)` are own-only).
- **Port defects a from-scratch generator hit.** The JVM template data read `@required` /
  `@maxLength` own-only, pinned by a test that still claimed the TS oracle did — #138 had
  moved TS, Python and C# to resolving reads. The JVM ownership guard would freeze a
  comment-less format (JSON) after run 1. Python emitted `__init__.py` into JSON-only output
  directories. C# reported a throwing generator as "metadata did not load cleanly".
- **Discoverability.** `meta init`'s scaffolded config and next steps named only the catalog
  and eject.

**What changed with this amendment.**

1. `meta generator new <name> [--scope entity|package|model]` (TypeScript) writes a working,
   commented generator into `codegen/generators/` and wires it into `metaobjects.config.ts`,
   so an author starts from something that runs and is drift-gated. Tested end to end
   (scaffold → gen → verify clean → model change convicted). It is a new command beside
   `eject`, not a change to it.
2. Model-walking exports: TypeScript `objectRefTarget`, `enumValues`, `toCamelCase` /
   `toPascalCase` / `toSnakeCase`, `servedPath`; Python `metaobjects.codegen.model_walk`;
   JVM `com.metaobjects.generator.ModelWalk` and `FileEmittingGenerator` in
   `metaobjects-codegen-base`.
3. The port defects above are fixed.
4. JSON Schema and OpenAPI 3.1 generators ship as **examples to copy** in
   `docs/recipes/generators/<port>/`, each exercised by a test in its port. They are not a
   product surface and nothing promises their output.
5. The codegen skill, the always-on agent context, `own-your-codegen.md`,
   `codegen-concepts.md` and the README lead with writing your own generator.

**What does not change.** The core/helper line of Amendment 3, `eject`, and the engine's
contract. A generator an adopter writes is theirs exactly as an ejected one is.

**Known gaps.** `meta generator new` is TypeScript-only; the other ports document a
copy-paste minimal generator that was run end to end. C# has no command that scaffolds the
owned `codegen/` project without ejecting a reference; the guide gives the two files. A
Python `module:symbol` that names a generator CLASS is taken as the generator itself and
fails at call time (the resolver sits in the eject module, which this change did not touch);
the guide says to name an instance or a factory function.

Guide: `docs/recipes/write-your-own-generator.md`.

### Amendment 5 (2026-10-11) — the stock generators are importable again; eject is how you customize

**Ruling (maintainer).** Asked whether adopters may import the stock entity, queries and
barrel generators again instead of having to own copies: *"Yes, everything should be
ejectable."* Two things follow, and both are the rule from here on:

- **Every stock generator can be run as shipped**, by importing its factory from its
  package. Nothing is copied, and an upgrade of the package is how its fixes arrive.
- **Every stock generator can be ejected except `template`**, when the adopter wants to
  change what it emits. Ejecting is the customization route; it is not a precondition for
  generating. `template` is the one permanent exception, in every port: it is the Mustache
  primitive and has no emit logic of its own to own.

**Supersedes** Decision 3 ("you cannot `import { entityFile } from
"@metaobjectsdev/codegen-ts/generators"`") and the clause of Decision 2 that makes
scaffold-and-own "the default and only taught path". Decisions 1, 4 and 5 and Amendments 1
to 4 stand.

**Why.** An assessment of an adopter estate found its owned copies of these generators were
almost pure duplication of the reference: a few lines of the adopter's own, and the copies
had already fallen behind the reference they were taken from. Decision 3 removed the
import so that there would be "no black-box to fight". What it also removed was the option
of not fighting at all. An adopter who needed nothing changed still had to carry a copy,
and a copy does not receive fixes: this ADR's own Consequences list "owned forks don't
auto-receive fixes" as a cost that diff and update "mitigate, not eliminate".

**What Decision 3 was solving, and why it stays solved.** The failure it addressed was an
adopter discovering mid-build that changing generated code meant forking the package or
fighting the three-way merge. `meta eject` (Amendment 1) did not exist when Decision 3 was
written. It now copies any reference at any time, with its helper runtime (Amendment 3,
2026-09-24), and the catalog names it beside every generator. The exit is one command away
whichever path a project started on, so restoring the import does not bring the old
failure back.

**What changed with this amendment.**

1. `entityFile`, `queriesFile`, `routesFile` and `barrel` are exported from
   `@metaobjectsdev/codegen-ts/generators` again. The config loader's two diagnostics for
   the removed imports went with the removal.
2. The catalog says how to import. Each registry entry carries `factoryExport`, and
   `meta gen --list` prints the import line that runs the generator as shipped
   (`wire.import` on the JSON row). It is resolved, not trusted: a gate imports each
   package's public factory module and requires that name, and requires the reference
   template of an ejectable generator to export the same symbol, so moving between the two
   paths is one import line. The catalog prints the import only. It does not derive the
   call: a factory's options are documented with the generator.
3. `callable` and `trace-helper` gained reference templates and left the package-only list.
4. `meta init` is unchanged in what it wires, which is nothing (Amendment 2 stands). Its
   scaffolded comment now shows the import first and eject as the way to change output.
5. The order of guidance in Amendment 4 gains a first step: **import a stock generator
   when it already emits what you want; write the generator you need when nothing does;
   eject a reference when one is close; hand-write only what the model cannot express.**

**What does not change.**

- **The core and helper line of Amendment 3.** An imported generator is still a reference
  helper. Its output is not covered by `docs/compatibility-policy.md` and may change in a
  MINOR; after an upgrade `meta verify --codegen` reports the difference as drift until the
  project regenerates. That is the trade for receiving fixes without a merge. An adopter
  who needs output to hold still across upgrades ejects.
- **Existing owned copies.** They keep running exactly as before, and `meta eject --list`
  keeps marking each one identical to, or differing from, the installed reference.
- **The byte-identity gate.** It holds every reference template to the factory of the same
  name, so the two paths start from the same output. The one difference is where the
  HTTP-adapter import points, because eject hands over that source too (Amendment 3).

**Not yet ejectable in this change.** The rule above was ahead of the code for four
TypeScript generators when this amendment was written: `shared-model`, `docs`, `api-docs`
and `mermaid-er`. Amendment 7 closed that list: the first three became ejectable and the
fourth was removed. The Java `entity` and `extractor` generators became ejectable in
Amendment 6. `template` is not on the list because it is the permanent exception. Every
port's generators run as shipped, selected by name.

### Amendment 6 (2026-10-11) — the Java `entity` and `extractor` generators are ejectable

**Ruling (maintainer).** Asked whether adopters may import the stock generators again:
*"Yes, everything should be ejectable."* An audit of every stock generator in all five ports
then found eight that could not be ejected, and the ruling on it was to make all of them
ejectable except `template`. This amendment is the Java part: `entity`
(`JavaObjectCodeGenerator`) and `extractor` (`ExtractorCodeGenerator`), both in
`metaobjects-codegen-base`.

**Why they could not be ejected.** The short form was "they share internal writer classes".
There were two separate defects behind it.

- **`entity` is not one class.** `JavaObjectCodeGenerator` selects a flavor and writes the
  binding provider. Each class body is emitted by a writer (`BaseObjectCodeWriter` and its
  three subclasses), and the arguments and the place each file lands come from two bases.
  The generator also called two `protected` naming steps on a writer it does not extend and
  named its sibling classes by bare name, which compiles only inside the writers' package.
  So a copy of the one file did not compile, and a copy that did would have owned none of
  the emit.
- **`extractor` was not a generator.** It was a step `entity` ran. No `<generator>` entry
  could name it, so an owned copy had nowhere to be wired, `-Dlist` had nothing to compare
  and `mvn metaobjects:verify` had nothing to run.

**Decision 1: the owned `entity` is the generator and everything that emits the class
body.** Eject copies seven files into one owned package: `JavaObjectCodeGenerator`;
`JavaCodeGenerator` and `BaseObjectCodeGenerator`, the bases that parse its arguments and
place each file; and the writers `BaseObjectCodeWriter`, `JavaCodeWriter`,
`PojoAwareCodeWriter` and `ValueObjectCodeWriter`. The registry declares the set
(`GeneratorInfo.ejectWith()`). Eject makes one edit beyond the package rename, and it is the
same rename seen from the importing side: an import of a class copied along is pointed at
the copy. The owned generator therefore extends and constructs owned classes only, and a
field, a constructor or an accessor is changed by editing the writer. Nothing is
subclassed.

What the copies still extend in the package is `MultiFileDirectGeneratorBase` (the
one-file-per-object loop and the write guard) and `FileDirectWriter` (indentation and
`println`). Neither holds emit of its own; they are to this generator what `GeneratorBase`
is to every other ejected one.

The first draft of this amendment copied `JavaObjectCodeGenerator.java` alone and named the
writers supported surface to subclass. The maintainer ruled that out. `template` is
excluded because it has no emit logic to own, and a generator shell whose class body stays
in the package is that exclusion under another name. Every other ejected Java generator
carries its own emit, and this one now does. The two bases come along for a concrete
reason: they are typed to the writer (`createWriter` returns one, `writeSingleFile` casts to
it), so a copy that extended the packaged bases could not hand them an owned writer, and
where a file lands is computed there from the same naming arguments the writer reads.

`extractor` copies `ExtractorCodeGenerator`, which holds its emit, with `JavaCodeWriter` and
`BaseObjectCodeWriter`, where it reads the package and class name of the type each extractor
casts to. Ejected into the same package as `entity`, the two generators share that one
copy, so a naming change is made once and both follow it.

**Decision 2: the naming steps stay `protected`, and no public view of them is added.** Both
generators name each generated type by calling `getLanguagePackage` and `getClassName` on a
`JavaCodeWriter`. That call compiles only in the writer's own package, which is why a lone
copy of the generator did not compile. Decision 1 removes the cause: `JavaCodeWriter` is
copied with each generator into the same package, so the call compiles in the copy as it
does in the reference. An earlier draft added public `javaPackageOf` / `javaClassNameOf`
methods for a generator in another package to call. Nothing is in another package any more,
so they were removed before release rather than shipped as a second name for each step.

**Decision 3: `extractor` is a generator of its own, and `entity` still writes its files
when nothing else will.** `ExtractorCodeGenerator` implements `Generator`: a `<generator>`
entry can name it, with the same naming args as `entity`. A pom that wires only `entity`
must keep emitting what it did, so `entity` still writes the extractors by default. What
decides between them is the run, not the adopter: the Maven plugin builds the whole
generator list before running any of it, and when a generator in it implements
`EmitsObjectExtractors` it sets `emitExtractors=false` on the others. That is the
aggregation `useNames` already uses, with one difference: it is set whatever the pom says.
`useNames` is a preference a pom may pin either way. With a separate extractor in the run,
`entity` writing the same files is the duplicate, so there is no second value to honour.
Without the derivation, an owned extractor wired beside `entity` would be a second emitter
of the same files: identical output would hide the duplicate, and the first edit to the
copy would fail the build as an output path collision.

**Decision 4: a generated class header holds nothing that varies between runs or between
copies.** The header comment of each class `entity` writes lost two lines. `Generated On:`
held the wall-clock second of the run. `mvn metaobjects:verify` compares bytes, so it
reported every class file as drifted unless it ran in the same second as the generate it
checked, and the drift gate could not be used on this generator's output at all.
`ObjectCodeWriter:` named the writer's class, which differs between a packaged writer and
an owned copy of it, so an unchanged copy would not have emitted the packaged bytes. That
line is dropped, not replaced by the generator's stable name: dropping it is the smaller
change, and it tells a reader of the class nothing the `extends` clause does not.

**What does not change.**

- **Packaged output, apart from those two header lines.** A pom that wires `entity`, with
  or without `flavor`, emits what it did less the two lines, so every regenerated class
  file differs once, in its header comment only. `ExtractorCodeGenerator.emit(...)` and its
  `protected` steps keep their signatures.
- **The core and helper line of Amendment 3.** Both generators are reference helpers, owned
  with `mvn metaobjects:eject -Dnames=entity,extractor -Dport=java`.
- **`template`.** It stays not ejectable in every port that ships it. It is the Mustache
  primitive: the template the adopter supplies is its emit logic.

**Proof.** `EjectedBaseGeneratorsCompileTest` compiles each generator's copy set in one
package against the module's public API. `EntityExtractorEjectRoundTripTest` ejects both
through the mojo, compiles them, and requires the unchanged copies to emit the packaged
generators' bytes over the persistence corpus in every flavor, with no line masked. It
requires an edit to each owned writer to reach the class body, and a rename in the owned
writer to move the owned extractor with it. It holds `-Dlist` to one verdict over a
generator and the classes copied with it, and `mvn metaobjects:verify` to passing on the
owned copies' output when it runs in a later second than the generate.
`StandaloneExtractorGeneratorTest` and `EmitExtractorsDerivationTest` hold the split
between the two generators.

### Amendment 7 (2026-10-11) — `shared-model`, `docs` and `api-docs` are ejectable; `mermaid-er` is removed; `template` is the one that is not

> **Superseded in part by Amendment 9.** The docs door's seam below (`docs.generators`, the
> `docsSurface` marker, the skip in `meta gen`) is gone: an owned docs copy is an entry in
> `generators` like any other. The rulings on `shared-model`, `mermaid-er` and `template` stand.

**Ruling (maintainer).** Amendment 5 recorded the rule, *"everything should be ejectable"*,
and listed what still was not. An audit of every stock generator in all five ports then
found eight that could not be ejected and recommended making all of them ejectable in 1.1.0
except `template`. The answer: *"Go with recommended extraction, everything except
template."* This amendment covers the TypeScript four: `shared-model`, `docs`, `api-docs`
and `mermaid-er`. The first three became ejectable. On the fourth, a second ruling: *"Is
that mermaid just an older version? We should have mermaid still in doc generation right?
If so let's just get rid of it entirely. Otherwise we do need mermaid in our docs."*
`meta docs` does still draw the diagrams, so the standalone generator was removed.

**Completes** Amendment 5's closing paragraph, "Not yet ejectable in this change", for
TypeScript. `shared-model` was held back because its output is a contract a consumer
verifies, and `docs` and `api-docs` because `meta docs` had no seam to run an owned copy
through. Each of those named a missing piece rather than a reason to refuse, and this
amendment supplies the piece. Amendment 6 did the same for the two Java generators.
Everything else in Amendment 5 stands.

**`shared-model`: the artifact stays in the package, the generator is owned.** Its output
is a contract: a consumer's `meta deps sync` hashes the artifact, checks the hash against
the manifest and loads the document with its own vocabulary. That was the reason it was
package-only, and it is the reason for the split, which is the one `cube-model` uses. Two
stages are public in `@metaobjectsdev/codegen-ts`. `buildSharedModel` loads the files,
selects by `include` and `exclude`, refuses a selection that is not closed or that needs
vocabulary a consumer does not ship, and serializes it. `renderSharedModelFiles` names the
two files, hashes the artifact and writes the manifest. The reference template calls both
and owns what belongs to the publishing project: which source files may contribute, and
where the published version comes from. An owned copy cannot change the bytes or the hash
without replacing those two calls, which is a decision and not an accident. A test
publishes with an ejected copy and has a real consumer sync, lock and verify the result.

**`docs` and `api-docs`: `meta docs` gained a seam.** The reason given was that these are
"the engine behind `meta docs` and have no seam to run an owned copy through". The seam:

- **Which generator runs.** The `docs` block of `metaobjects.config.ts` gained
  `generators`, the docs door's own list, and `Generator` gained a marker,
  `docsSurface: "model" | "api"`. An owned copy carries the marker and is listed there:
  `docs: { generators: [docsFile()] }`. `meta docs` runs it in place of the packaged
  generator for that surface. `meta verify --docs` calls `meta docs`, so it checks the
  committed pages against the copy. An entry with no marker, or two for one surface, is
  refused by name.
- **Not in the top-level `generators`.** That array is what `meta gen` runs, and
  documentation keeps one door (ADR-0021 D1, ADR-0025). The copy is imported and called in
  the same file as every other owned generator, in the list that belongs to the command
  that runs it. A copy placed in `generators` by mistake is skipped by `meta gen` with a
  warning that names `docs.generators`, and `meta docs` does not pick it up from there.
  Every signal about a skipped doc generator covers it, and tells its owner to move the
  copy where a packaged generator is removed: the run's reported skips and next step, the
  `meta verify` advisory, and the `meta gen --list` row, which reads as wired once the copy
  is in the docs block.
- **What the door tells it.** `meta docs` used to pass the cross-surface facts as factory
  options: where the api pages are, whether the model pages are written. A listed generator
  is already constructed, so those facts now ride on the context as `ctx.docsDoor`. The
  model and api generators are told the same thing, so their links to each other agree.
  Under the door those facts decide; a generator's own options decide only on a direct
  call, which has no door.

The packaged `docsFile()` and `apiDocsFile()` do not carry the marker. They are what
`meta docs` runs when nothing is listed, so they need no listing anywhere, and one placed
in `generators` still draws the ADR-0025 warning and is still skipped. Nothing changes for
a project that owns no docs generator: a gate holds the packaged generators to the same
bytes under the door as they wrote from the same facts as options.

The `requirements` and `agent` surfaces of `meta docs` are not generators in the catalog
and stay packaged. *(Superseded. Amendment 8's eject census registered both, as
`requirements` and `agent-docs`, and made them ejectable; Amendment 9 removes the docs door
this amendment describes, so every docs generator, these two included, is an ordinary entry
in `generators`.)*

**`mermaid-er` is removed, not ejected.** It was the older home of the ER diagram: a
generator `meta gen` ran, writing the whole-model diagram and a section per entity to a file
of its own (`docs/model.md`). ADR-0020 moved the diagram into the neutral docs engine, and
since then `meta docs` has drawn it on its overview page (`README.md`) and has drawn each
entity's neighbourhood on that entity's page. The standalone generator stayed as a
deprecated back-compat wrapper that `meta docs` never ran. Making it ejectable would have
handed adopters a copy of the thing the docs door replaced, with wiring that is not the
docs door's. So `mermaidErDiagram()`, its registry row, the cross-port manifest row and
its exports are gone, and the diagram builders stay where `meta docs` uses them
(`renderMermaidErBlock`, public for an owned `docs` copy, and the neighbourhood diagram).
A config that still names `"mermaid-er"` or imports `mermaidErDiagram` fails with a message
saying it was removed and that `meta docs` draws the diagram; the import is diagnosed both
in the config and in a module the config imports. ADR-0022 Part 2 D1 is amended to match.

**What a copy owns in the docs tier, and what stays.** Owned: which nodes get a page, where
a page lands, the overview page, and which forms of the API reference are written. In the
package, and public so a copy imports only the engine: the page payloads
(`buildEntityDocData`, `buildTemplateDocData`, `buildApiModelForRun`), the renderers
(`renderDocPage`, `renderEntityApiPage`, `renderApiIndex`, `renderAgentApi`), the ER
diagram and the page-placement helpers. The wording of a model page was already an
adopter's without ejecting, by a template file of the same name under `templates/docs/`.

**`meta eject` prints the docs door's wiring for a docs generator.** The registry entries
for `docs` and `api-docs` declare their `docsSurface`, and a gate requires each reference
template's generator to carry the same value. For those two, `meta eject` prints the import
and `docs: { generators: [...] }`, says that `meta docs` runs the copy, and never sends the
reader to the top-level `generators`. Its JSON row carries
`wire.into: "docs.generators"`. `meta eject shared-model` prints the entry with the options
the factory needs, `sharedModelFile({ name, include })`.

**Two defects in `meta verify --codegen` came out of proving this.** The gate regenerates
into a temporary tree, and it gave generators neither the project's own source files nor a
way to read the project. So it failed with "no source files to load" for any project that
wired `sharedModelFile()`, packaged or owned, and would have read the version default from
the temporary tree. `runGen` now takes `inputRoot`, and generators read the project
through `ctx.inputRoot`. `ctx.projectRoot` keeps its meaning, the root output paths are
keyed under, because owned `entity` and `routes` copies compute their adapter import
against it.

**Still not ejectable: `template`, in every port that ships it.** It is the Mustache primitive. The
adopter already supplies the template, the walk and the name, and the generator has no
emit logic of its own, so a copy would own nothing. TypeScript, Java, C# and Python rule
the same way, and `meta gen --list` marks it `package-only`. This is the one entry the rule
"every stock generator can be ejected" does not reach, and it is not a gap to close. The
rest of the audit's list is outside TypeScript and is not covered by this amendment.

### Amendment 8 (2026-10-11) — the eject contract: every generator hands over its emit, and a test in every port holds it to that

**Ruling (maintainer).** Asked whether every stock generator should be ejectable: *"Yes,
everything should be ejectable."* An audit of all five ports followed. It found that three
separate pieces of work had each made a named list ejectable, that the rule had become
stricter each time, and that the stricter rule was never applied back to the whole catalog.
The newest generator had been built as a thin copy two weeks after "ejecting a helper hands
over all of its code" was written, with every lane green. No test stated the rule, so nothing
failed when a generator broke it. The maintainer accepted the audit's six recommendations:

1. **The owned copy holds the emit, in TypeScript too.** A TypeScript reference template that
   calls a packaged `render*` composer hands over which objects get a file and where it
   lands, and nothing that writes the file. That is not ownership. The TypeScript references
   are made whole by copying the template modules a reference calls into the project with
   it, the way `meta eject` already copies the HTTP adapter, and not by inlining them by
   hand.
2. **Naming and type-mapping tables are engine.** They stay packaged and public. Everything
   that returns emitted text is handed over.
3. **The docs command's emitter is in scope in C#, Python, Java and Kotlin**, as the
   TypeScript docs tier already is. The docs-site builders are exempt: `meta docs
   --scaffold-site` already copies the site's templates and assets, and those are what an
   adopter changes.
4. **The Java generators that no registry listed are registered**, and the four that are not
   deprecated get eject source. The deprecated Mustache generator is registered and exempt.
5. **`template` is exempt in every port that ships it.** It is the Mustache primitive: the
   template and the walk the adopter supplies are its emit logic.
6. **The prompt-tier emitters are handed over in every port**, although a shared corpus
   pins their output byte for byte. `shared-model` got the same answer for the same
   objection.

**Supersedes.**

- **FR-040 section 4.2**, "Not chosen: shipping fat reference templates that inline the
  renderer". The choice it rejected is the rule now, reached by copying the template
  modules and not by inlining.
- **The eject-in-every-port design's rule** "A copy imports only public API. Where a
  reference generator uses an internal helper, the helper is made public in the same
  change." A helper that writes output is copied with the generator. Making it public
  leaves the adopter calling code they cannot edit.
- **Decision 2's clause** "A copied generator imports the primitives from the package but
  owns the emit logic", as a description of what shipped. It described the intent. Until
  this amendment's pending list is empty it does not describe every generator.
- **Amendment 3's "Ejecting a helper hands over ALL of its code"**, as a description of what
  shipped. It was true of the runtime helpers a generator's output imports and of the
  TypeScript `routes` composition. It was not yet true of the emit behind `entity`,
  `queries`, `names`, the prompt tier or the UI tier.

**The standard.** For every stock generator, in every port:

- **It is in the registry.** A generator that is not registered is outside the catalog, the
  eject command and every test that reads them.
- **It ships eject source**, unless the shared manifest exempts it with a written reason
  and the ruling that grants it.
- **Its owned copy holds its emit.** Ejected alone into an empty project, the copy compiles
  or loads, calls nothing that writes output from the package, and emits what the packaged
  generator emits.

**The engine surface.** An owned copy still imports the package. What it may import is
written down per port, in the shared manifest
(`fixtures/generator-registry-conformance/registry.json`, `eject.engineSurface`):

- `codegenPackages` names the namespaces that hold generators and their emit code.
- `engine` lists the members of those namespaces an owned copy may still import: the
  generator base and runner, the file writer and formatter, questions about the model (which
  objects are served, the TPH plan, which templates respond), and the naming and
  type-mapping tables of ruling 2.
- Everything else inside `codegenPackages` writes output and is handed over with the
  generator.
- Everything outside `codegenPackages` is core by Amendment 3 (the loader and metamodel,
  the runtime, render and the reply parser) and is imported freely.

Adding a module to `engine` is a reviewed decision in one file. It cannot happen by leaving
a name off a list.

**Engine-surface names that were a judgment call.** Most of each `engine` list is a base
class, a runner, a writer or a naming table, and needs no argument. These names sit closer
to the line. Each answers a question about the model and returns no emitted text, which is
the rule of ruling 2, but each was classified by that rule and not ruled on by name. They
are listed so a maintainer can review them in one place. A name on an `engine` list is not
checked further by the guard.

| Port | Names |
|---|---|
| TypeScript | `requirement-walk.ts`, `relation-resolver.ts`, `render-context.ts`, `templates/find-inbound.ts`, `templates/find-templates.ts`, `render-engine/framework-provider.ts` |
| C# | `ReportRows`, `PackageBindingResolver`, `GeneratorApplicability` |
| Java | `BaseObjectCodeGenerator`, `SpringM2mSupport`, `AutoSetSupport`, `TphPlan`, `FindInbound`, `GeneratorApplicability`, `CodeGenMetaDataProvider`, the single-file generator bases and the JSON and HTML writer bases (`SingleFileDirectGeneratorBase`, `SingleJsonDirectGeneratorBase`, `SingleHtmlDirectGeneratorBase`, `JsonDirectWriter`, `HtmlDirectWriter`) |
| Kotlin | `ExposedApi`, `ExposedImports`, `KotlinGenUtil`, `KotlinM2mSupport`, `Fr019SharedEnum` |
| Python | `value_objects`, `find_inbound`, `tph_plan`, `requirement_walk` |

**Exemptions.** Each is an entry in the shared manifest with its reason.

| What | Port | Why |
|---|---|---|
| `template` | TypeScript, C#, Java, Python | The Mustache primitive. The adopter's template and walk are its emit logic (ruling 5). |
| `mustache` | Java | Deprecated in favour of `template` (ADR-0021 D4), kept so existing poms build (ruling 4). |
| The docs-site builders | TypeScript | Not a generator. The site's templates and assets are already copied into the project (ruling 3). |

Angular's generators are outside the census because the package is not published
(ADR-0048). The census reads the publish set, so they enter it on promotion.

**The guard.** Every port has an eject-contract test, driven by the shared manifest. Each
generator there carries `"eject": "full"` or an exemption.

1. **Census.** The test scans what the port ships for every generator implementation and
   fails on one the registry does not hold: every exported factory whose type returns a
   `Generator` in the published TypeScript codegen packages, every concrete `Generator`
   class on the Maven plugin's classpath, every `IGenerator` in the shipped C# assemblies,
   every class with a `generate` method under `metaobjects.codegen`. It also holds the
   registry to the names the manifest gives the port.
2. **Completeness.** Every registered generator ships eject source unless exempt. The other
   hand-kept lists are derived from the registry or held equal to it: the TypeScript
   reference directories, the JVM reference sources each jar ships, the C# embedded
   resources, and the compile-test lists.
3. **Depth.** Each generator is ejected alone and compiled or loaded. The test resolves what
   the copy references in the codegen packages and fails on anything outside the engine
   surface. The unchanged copy must emit what the packaged generator emits, over shared
   models that make every generator emit something. One difference is allowed: an owned
   copy's output imports the helper runtime the adopter owns.

   How each port resolves a reference:

   | Port | What is read | What counts |
   |---|---|---|
   | TypeScript | The compiler's checker, each binding followed through any barrel to the file that declares it | A static import or re-export, type-only ones too; an inline `import("…").Type`; a dynamic `import("…")`, counted as the module it names |
   | C# | The Roslyn semantic model of the owned file | Every type the file names |
   | Java, Kotlin | The constant pool of the compiled copy | Every class the bytecode refers to |
   | Python | The syntax tree of the owned module | Import statements, and `importlib.import_module` / `__import__` on a string literal |

   A type declared in an emit module counts in TypeScript because a copy that imports it is
   still tied to that module's shape.

The tests that asserted a gap were removed with the lists they pinned: a `--list` test that
required named generators to be `package-only`, and a Java test that pinned the set of
generators with no eject source.

**The pending list, and the release gate.** The standard is ahead of the code. Every place
it does not hold yet is one entry in the manifest's `eject.pending` list: the generator, the
port, the assertion and the gap number below, and for a depth entry the packaged modules the
owned copy still references. The list works in both directions.

- A gap that is not listed fails the port's test.
- A listed entry that now passes fails it too, so closing a gap means deleting its entry in
  the same change. A depth entry is compared module by module, so a copy that stops
  importing one of three packaged modules fails until the entry says so.

**1.1.0 does not ship with a non-empty pending list.** `scripts/eject-release-gate.mjs`
refuses a version with no prerelease suffix while the list holds an entry. A manifest that
cannot be read is refused. A prerelease version (`1.1.0-rc.3`, or `1.1.0rc3` as PyPI spells
it) is allowed, because a release candidate is how the remaining entries get exercised by an
adopter. An empty list is a
proven one: each port's test fails on a gap that is not listed, so nothing can be left out
of the list to pass the gate.

Every scripted path that publishes or tags a release calls the gate:

- `scripts/release.mjs` calls it first in its preflight, before anything is built or
  published.
- `scripts/finish-release.mjs` calls it as gate 0, before the tag.
- The four publish workflows (`publish-npm.yml`, `publish-python.yml`, `publish-java.yml`,
  `publish-csharp.yml`) run it as the step after checkout, with the version that workflow
  is about to publish: the committed one, or in `publish-csharp.yml` the `version` input
  when one is given.

A tag push cannot be exercised in the repository's own checks, so a test is what holds the
workflows to the rule. `scripts/eject-release-gate.test.ts` parses each workflow, walks
each job's steps in order to check that the gate step comes before the first publishing
step, and runs the gate step's own shell against a throwaway repository. The same test
fails when a publish workflow is added that it does not list.

Four publishes are typed by hand, and only the procedure holds them to the rule. They are
the `bun publish` loop that promotes npm (`docs/RELEASING.md` step 3), the `bun publish` of
an isolated one-package patch, the `uv publish` that is the PyPI fallback when its workflow
cannot run, and the local `mvn -Prelease deploy`. `docs/RELEASING.md` has the gate as the
command before each. An operator who skips it is not stopped at the publish. The first
refusal is then `scripts/finish-release.mjs`, which withholds the tag. (Since 2027-01-01
`docs/RELEASING.md` has none of these four: every publish runs through a workflow or script that
calls the gate.)

**The gaps.** `gap` in a pending entry is a number from this list.

| # | Gap | State |
|---|---|---|
| 0 | TypeScript generators with no reference template: `shared-model`, `docs`, `api-docs`. `mermaid-er` is removed, not ejected. | Closed by Amendment 7. The three copies call packaged builders, which is gap 3 |
| 1 | Java `routes`, `dto` and `value-object` did not compile when ejected alone. | Closed before this amendment |
| 2 | TypeScript `requirementsFile` and `agentDocsFile` were in no registry. | Registered here as `requirements` and `agent-docs`; reference templates pending |
| 3 | TypeScript reference templates that call packaged composers. | Pending |
| 4 | Prompt-tier emitters that stay packaged in C#, Python, Java and Kotlin. | Closed in C#, Python, Java and Kotlin |
| 5 | Fragment emitters behind otherwise whole generators (shared enums, M:N navigation, doc comments, record builders). | Closed in C#, Python, Java and Kotlin. Kotlin `Fr019SharedEnum` is engine, not handed over: it writes nothing, and the type mapper takes its `ProvidedEnumConfig` as an argument |
| 6 | The docs command's emitter in C#, Python, Java and Kotlin is not a registered `api-docs`. | Closed in C#, Python, Java and Kotlin |
| 7 | Java generators outside the registry. | Registered here as `plantuml`, `html-docs`, `ai-docs`, `json-schema` and `mustache`. The first four ship eject source, each with its writer; `mustache` is exempt |
| 8 | The docs-site builders. | Exempt (ruling 3) |
| 9 | Python generators that called another generator's packaged module. | Closed before this amendment |
| 10 | Angular has no reference templates. | Outside the census until the package is published |
| 11 | Tests that asserted a gap, and hand-kept lists. | Closed here |
| 12 | Documents that claimed more than the code delivered. | Corrected here, below |
| 13 | An owned Java `entity` constructs the packaged `extractor` generator when no extractor is in the run. Found by the guard on its first run. | Closed. `entity` writes no extractors and constructs no extractor generator; `extractor` is the one entry that writes them (Amendment 9) |

**What the guard found on its first run**, beyond the gaps the audit listed:

- Gap 13.
- The Java PlantUML generator threw on any model whose package has one segment. It had no
  registry entry, so no registry-driven test had ever run it. Registering it put it in two
  such suites, both failed, and the generator is fixed.
- The registry-driven suites in each port now run the newly registered generators too.
- The TypeScript `requirement-tests` copy imported two types, the renderer's argument record
  and the renderer signature, from the packaged generator and its template. They are the
  contract a renderer is written against, so they are now declared beside the requirement
  walk, which is engine. The package's exports are unchanged.

**Stated limits of the guard.** Each of these is a place where the guard checks less than
the standard says. They are written down so that a green run is not read as more than it
is.

*What the reference scan cannot see.*

- **JVM: a dependency that leaves no class reference in bytecode.** The scan reads the
  compiled constant pool. `javac` inlines a `static final` String or primitive constant, and
  the Kotlin compiler inlines a `const val` and the body of an `inline` function, so a copy
  that reads one of those from an emit class shows no reference to it. The constant pool is
  used because it is one reader for both JVM languages and it sees what the code calls
  after resolution, with no second parser to keep in step with two compilers.
- **TypeScript and Python: a module name built at run time.** `import(name)` and
  `import_module(name)` with a computed name cannot be resolved by reading the file. A
  string literal is read in both.

*What is compiled, and from what.*

- **Kotlin depth does not run the eject goal.** The goal lives in `maven-plugin`, which
  depends on `codegen-kotlin`, and the Kotlin compile test has to live in `codegen-kotlin`.
  The test reads the reference sources the jar ships (the generator and the classes eject
  copies with it), rewrites each package line and the imports the copies have of one
  another, and compiles them together. Those are the two edits eject makes to a Kotlin copy.
  If eject starts doing more than that, this test will not see it.
- **The Java docs generators' page templates are not in the reference scan.** `api-docs`
  reads its page text from the classpath. Eject copies the templates into the adopter's
  resources and points the copied provider at them, and the depth test puts those resources
  on the owned classes' path so the copy reads them, but the scan sees classes, not text. A
  template that called a packaged helper would not be seen.
- **C# compiles the generator and the emitters eject hands over with it**, which is every
  file eject writes under `codegen/generators`. The helper-runtime files eject writes
  elsewhere are compiled by `HelperRuntimeTests`, against the web framework they need.

*What "emits what the packaged generator emits" allows.*

- **One difference per port: the helper-runtime import.** Amendment 3 hands the runtime
  over, so an owned copy's output imports it from the project and the packaged output
  imports it from the package. TypeScript compares the import block as a set for the three
  generators that hand the HTTP adapter over. Python compares `routes` as a multiset of
  lines. C# rewrites one `using`. Java points the packaged generator at the owned runtime
  package.
- **"Emits something" is per generator, across the shared models.** No one model makes
  every generator emit: a prompt generator needs a template, a grid generator a layout.
  Each generator must emit over at least one model, and is compared over empty output on
  the models that do not concern it.
- **TypeScript `shared-model` refuses one of the shared models**, because it re-reads the
  sources strictly. The packaged and the owned generator must refuse it with the same
  message. That is a comparison of two refusals, not of two outputs.
- **Java compares `entity` in one flavour** (`type=interface`). The flavours are covered by
  `EntityExtractorEjectRoundTripTest`.

*What the census does not reach.*

- **Angular**, because its package is not published (above).
- **Python modules outside `metaobjects.codegen`.** The scan walks that package, which is
  where every generator lives today.
- **`exemptEmitters`.** An entry is checked for a path that exists, a reason and a ruling.
  That the code at the path is not a generator is the ruling's claim, and no test checks
  it.
- **One hand-kept list is left:** the compile test in the Java `codegen-base` module, which
  cannot see the registry from where it sits.

*What changed in existing tests so the new rows could run.*

- **The older registry-conformance tests in C#, Java and Kotlin subtract the names
  with a pending census entry.** The manifest lists `api-docs` for those ports (gap 6) and
  the Java and Kotlin registries do not hold it yet. The pending entry is the one record of
  that difference. Deleting the entry removes the subtraction, as it has in C# and Python.
- **Two registry-driven Java suites pass an `outputFilename` argument** to generators that
  write one file, so the five newly registered rows run in them. It is a test argument;
  no generator changed.
- **The TypeScript test "no docs-layer entry is left that `meta gen` runs" now names two:**
  `requirements` and `agent-docs`. `meta gen` runs a wired factory of either. That was
  true before they were registered and is visible now.

**Document corrections.** Each of these claimed more than the code delivered.

- Decision 2 and Amendment 3 of this ADR, superseded above.
- `docs/features/own-your-codegen.md` said owning a generator means owning the code it
  writes and the code that code calls. It now says where that is not yet true and points
  here.
- `server/java/README.md` listed the PlantUML and Mustache modules as ejectable codegen.
  Neither had eject source.
- The Java registry's documentation pointed at a design passage for "why some registered
  generators deliberately carry no eject source". No such passage exists. It now points at
  the shared manifest, where each exemption has its reason.
- `fixtures/generator-registry-conformance/README.md` gained the `eject` contract.

**What does not change.**

- **The core and helper line of Amendment 3.** A generator is still a reference helper.
- **Amendment 5.** Every stock generator still runs as shipped, by import or by name.
  Ejecting is how an adopter changes what one emits.
- **Existing owned copies.** They keep running. A copy made before a gap closes keeps
  calling the package where it did; re-ejecting takes the whole emit.
- **Packaged output.** This amendment adds registry rows and tests. No generator emits
  different bytes because of it.

### Amendment 9 (2026-10-12) — one way to generate: every generator, docs included, is an entry in the project's generator list; the docs commands are removed

**Ruling (maintainer).** Amendment 7 gave the docs door a list of its own, a marker on the
generators it runs, and a skip in the gen command for anything carrying the marker. The ports
that followed copied that shape. The maintainer then ruled it out:

> *"Meta gen should never auto generate anything. There should be a config file (native
> options can differ such as using maven) that says what is or isn't generated and what
> inputs to pass in."*
>
> *"The java version using maven is not automatic. You only add it there if you want codgen.
> Thats how it should fucking work. So java should do all codegen one way. All languages
> should do it one way."*
>
> *"Get rid of it, as I don't see a benefit of having two approaches."* ("It" is the
> separate docs command and the Maven docs goal.)
>
> *"Do A and call it 1.1.0."* (A is the whole redesign in one release.)
>
> *"You can also just have the LLM fix the fucking config files. We don't have to write
> super complicated upgrade scripts all the time."*

A survey of nine code generators (Prisma, GraphQL Code Generator, OpenAPI Generator, buf,
jOOQ, sqlc, Smithy, TypeSpec, NSwag) found the same shape in each: one file lists the
generators, each entry carries its own output location and options, documentation is one
more entry in that list, and one command runs the list. None has a separate docs command.

**The rule, for all five ports.**

1. Every generator is an entry in the project's native generator list, with its inputs in
   the entry. That includes the api reference, the model pages and every other page of
   documentation.
2. One command runs the list: `meta gen` (TypeScript), `dotnet meta gen` (C#), `metaobjects
   gen` (Python), `mvn metaobjects:generate` (Java and Kotlin). `verify --codegen` (Maven:
   `metaobjects:verify`) regenerates the same list and diffs it.
3. Nothing is generated that the list does not declare. There is no default set of
   generators, documentation included.
4. There is no docs command, no docs goal, no docs marker on a generator, no logic in a gen
   command that skips documentation, and no second list.
5. A gen command's `--generators <names>` flag (TypeScript, C#, Python) narrows a run to
   declared entries, by registry name. It never adds a generator the list does not declare;
   naming one is refused. This is how a project writes its documentation without its code.
   Maven does the same natively: a second `<execution>` of `generate` with its own
   `<generators>`, run as `mvn metaobjects:generate@<execution-id>`.

**Where the list is, per port.**

| Port | The list | Scaffolded by |
|---|---|---|
| TypeScript | `generators` in `metaobjects.config.ts`; output locations are `targets` | `meta init` |
| C# | `codegen/Generators.cs`: a static list of constructed generators with their options as init properties. `codegen/Program.cs` is a two-line entry point that passes that list to `CodegenCli.Run` | `dotnet meta init` (new in 1.1.0); `dotnet meta eject` writes the three files when missing |
| Python | `targets.<name>.generators` in `metaobjects.config.yaml`, each target with its `outDir`; a generator's options are a top-level block named for it (the `requirementTests` precedent) | the adopter; the port has no `init`, and the migration section shows the file |
| Java, Kotlin | `<generators>` in the `metaobjects-maven-plugin` `<configuration>`, one `<generator>` per entry with its options in `<args>` | the adopter's pom; unchanged from 1.0 |

**Inputs that were docs flags, per port.** Each row is an option of a list entry now.

| Former input | TypeScript | C# (`ApiDocsGenerator` init property) | Python | Java, Kotlin (`<args>` of the api-docs entry) |
|---|---|---|---|---|
| Output directory (`--out`, `docs.outDir`, `<outputDirectory>`) | `targets.docs.outDir` | `OutDir` | `targets.<name>.outDir` of the target that lists `api-docs` | `outputDir` |
| Page layout (`--layout`, `docs.layout`, `<layout>`) | `targets.docs.outputLayout` | none: C# writes `package` | none: Python writes `package` | `layout` (`flat` or `package`, default `flat`) |
| API sub-directory (`--api-subdir`, `<apiSubDir>`) | `apiDocsFile({ subDir })` | `ApiSubDir` | `apiDocs.apiSubDir` | `apiSubDir` (default `api/java`, Kotlin `api/kotlin`) |
| Project label (`--project`, `<projectName>`) | none: TypeScript had no such flag and its pages carry no project label | `ProjectName` | `apiDocs.projectName` | `projectName` |
| Model back-link base (`--model-base-url`, `--base-url`, `docs.baseUrl`, `<modelBaseUrl>`) | `apiDocsFile({ modelBaseUrl })` (1.0's `docs.baseUrl` and `--base-url` were read by no generator) | `ModelBaseUrl` | `apiDocs.modelBaseUrl` | `modelBaseUrl` |
| Which surfaces (`--model`, `--api`, `--requirements`, `--agent`, `docs.surfaces`, `<language>`) | which factories are listed: `docsFile()`, `apiDocsFile()`, `requirementsFile()`, `agentDocsFile()` | whether `ApiDocsGenerator` is listed | whether `api-docs` is listed | which class is listed: `JavaApiDocsGenerator`, `KotlinApiDocsGenerator`, or both |
| Other ports' api pages to link (`docs.apiSurfaces`) | `docsFile({ apiSurfaces })` | n/a | n/a | n/a |
| Template overrides (`--templates`) | `docsFile({ templates })` | n/a | n/a | n/a |
| Owned docs generators (`docs.generators`) | the owned copy in `generators`, like any other | the owned copy in `Generators.cs` | the owned module in a target's `generators` | the owned class in `<generators>` |
| Metadata providers (`--provider`) | n/a | n/a | top-level `providers` (already there) | n/a |

The C# namespace the api pages cite stays the gen run's `--namespace`, as today.

**TypeScript work that had no generator.** `meta docs` did two things that were not
generators, and both become one:

- `--metamodel` (the reference of the built-in vocabulary) becomes `metamodelDocsFile()`,
  registry name `metamodel-docs`, ejectable like the rest.
- `--site` (the HTML site) becomes `docsSiteFile({ prompts })`, registry name `docs-site`.
  Its builder stays packaged under Amendment 8 ruling 3, and its manifest exemption now
  reads: the builder is engine; what an adopter changes is the site's templates and
  assets. `--scaffold-site`, which copied those, becomes `meta eject docs-site`, which
  copies the same files to the same place (`codegen/docs-site/`).

Docs factories default to `target: "docs"`. A run that lists one while `targets` has no
`docs` entry is refused, naming the generator and the missing target: documentation is
never written into the code's output directory by default. The cross-link facts the docs
door used to build (`ctx.docsDoor`) are built by the runner from the declared entries,
so the model and api pages still agree on where each other is.

*How the runner reads them (TypeScript, as built).* Per target: the api reference pages
are the entries carrying `emitsApiDocs: { subDir }` (`apiDocsFile()`), and the model pages
exist when an entry carries `emitsModelDocs` (`docsFile()`). Both reach a generator as
`ctx.docs`, beside the agent schema, which `meta gen` builds only when `agentDocsFile()`
asks. These two markers are cross-link facts in the family of `emitsHonoRoutes` and
`mountsRoutes`; they are not the docs marker this amendment removes, and nothing reads them
to decide whether or where a generator runs. A factory option given explicitly wins over
the fact (`docsFile({ apiSurfaces })`, `apiDocsFile({ modelSurface })`). A run narrowed by
`--generators` still reads every run-level fact, markers included, from the whole declared
list, so a narrowed run writes what a full run writes for those entries.

*The two TypeScript cells corrected from the first draft of this amendment.* The draft
mapped a project label to `apiDocsFile({ projectName })` and the model back-link base to
`modelBaseUrl` on both `docsFile()` and `apiDocsFile()`. TypeScript's `meta docs` had no
`--project` flag and its api pages carry no project label, so there is nothing to map; and
its `docs.baseUrl` / `--base-url` were parsed and read by no generator. The back-link is an
api page's link to its model page, so the option lives on `apiDocsFile()` only; the model
pages' links to api pages hosted elsewhere were already `docsFile({ apiSurfaces })` with a
`baseUrl` per surface.

`meta agent-docs`, `meta init --refresh-docs` and their C# and Python counterparts are not
documentation of the model. They install the agent-context files and are unchanged.

**Messages.** The text is fixed. Each removed command exits non-zero (2) after printing its
line. `<section>` is `TypeScript`, `C#`, `Python` or `Java and Kotlin`.

A removed docs command or goal prints:

```
<removed> was removed in <version>. `<gen>` writes documentation now: declare each docs generator <where>. See https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md, section "<section>".
```

| Port | `<removed>` | `<version>` | `<gen>` | `<where>` |
|---|---|---|---|---|
| TypeScript | `meta docs` | 1.1.0 | `meta gen` | in `generators` in metaobjects.config.ts |
| C# | `dotnet meta docs` | 1.1.0 | `dotnet meta gen` | in codegen/Generators.cs |
| Python | `metaobjects docs` | 1.1.0 | `metaobjects gen` | in a target's `generators` in metaobjects.config.yaml |
| Java, Kotlin | `metaobjects:docs` | 8.1.0 | `mvn metaobjects:generate` | as a <generator> entry in the plugin's <generators> |

The Java and Kotlin line, exactly, as `DocsMojo` prints it:

```
metaobjects:docs was removed in 8.1.0. `mvn metaobjects:generate` writes documentation now: declare each docs generator as a <generator> entry in the plugin's <generators>. See https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md, section "Java and Kotlin".
```

TypeScript `meta verify --docs` prints:

```
`meta verify --docs` was removed in 1.1.0. `meta verify --codegen` checks documentation now, with everything else `generators` declares. See https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md, section "TypeScript".
```

A gen command given a 1.0-shape config fails before it writes anything. It never runs and
writes nothing silently. It prints:

```
<gen>: found 1.0 docs configuration (<what>). Nothing reads it any more, so this run would write no documentation. Declare each docs generator <where>. See https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md, section "<section>".
```

`<gen>` here is the command's own name (`meta gen`, `meta verify` for its `--codegen` gate,
`dotnet meta gen`, `metaobjects gen`, `metaobjects:generate` or `metaobjects:verify`). What counts as 1.0 shape, and `<what>`:

| Port | 1.0 shape | `<what>` |
|---|---|---|
| TypeScript | a `docs` key in the config | `the docs block in metaobjects.config.ts` |
| C# | `--project` or `--model-base-url` passed to `gen` | the flags given, e.g. `--project` |
| Python | a top-level `docs` key in the config | `the docs block in metaobjects.config.yaml` |
| Java, Kotlin | `<language>`, `<apiSubDir>`, `<layout>` or `<modelBaseUrl>` in the plugin's `<configuration>` | the elements found, then ` in the plugin's <configuration>` |

A gen command with no list at all fails too, for the same reason:

| Port | Case | Message |
|---|---|---|
| TypeScript | no `metaobjects.config.ts` | `meta gen: no metaobjects.config.ts. Nothing is generated until a config declares it, documentation included; \`meta init\` writes one. A 1.0 project that ran \`meta docs\` with no config: see https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md, section "TypeScript".` |
| C# | no `codegen/Generators.cs` | `dotnet meta gen: no codegen/Generators.cs. The generator list lives there in 1.1.0, documentation included; \`dotnet meta init\` writes it. See https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md, section "C#".` |
| Python | no `metaobjects.config.yaml` | `metaobjects gen: no metaobjects.config.yaml. The generator list lives there in 1.1.0, documentation included. See https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md, section "Python".` |
| Java, Kotlin | no `<generators>` | unchanged: the goal runs nothing, as in 1.0, because a pom that binds the goal and lists nothing is a declaration Maven reads literally |

A list that is present and empty is not an error. It writes nothing and says so, as today.

*Correction (2026-10-14, before 1.1.0 shipped).* The first text of these lines named the guide
by its repository path, `docs/features/migrations/docs-are-generators.md`. No installed package
ships that file and an adopter's repository does not have it, so the pointer led nowhere. Every
line names it by its full public URL instead, as above, and the skills do the same.

**The migration section.** `docs/features/migrations/docs-are-generators.md` has one
section per port, headed exactly `TypeScript`, `C#`, `Python`, `Java and Kotlin`. Each
section is written for a coding agent to apply by hand to an adopter's config, with no tool:

1. What the 1.0 project has: the command or goal it runs, and its config, as a literal
   before block.
2. The same project in 1.1.0, as a literal after block that writes the same pages to the
   same paths.
3. A table from each 1.0 flag, key or element to its new option (the table above, for that
   port).
4. What to change in scripts and CI: the docs command becomes the gen command, and a run
   meant to write only documentation passes `--generators` with the docs entries' names
   (Maven: a second execution).
5. TypeScript only: the no-config case. A project that ran `meta docs` with no
   `metaobjects.config.ts` writes one, with a `docs` target and `docsFile()`, and nothing
   else.

No upgrade script exists and none is to be built. `meta upgrade --apply` does not rewrite
generator configs.

**Java and Kotlin: what this change does.** `DocsGenerator` (the marker), the skips in
`metaobjects:generate` and `metaobjects:verify`, and the docs goal's body are deleted.
`JavaApiDocsGenerator` and `KotlinApiDocsGenerator` are ordinary generators that read
`outputDir`, `apiSubDir`, `layout`, `projectName` and `modelBaseUrl` from `<args>`. The
`docs` goal is kept only to print the line above, because Maven's own error for a missing
goal names neither the replacement nor the migration section. `metaobjects:verify`
regenerates an api-docs entry's `outputDir` like any other; give it a directory that holds
generated files only.

**Java `entity` writes no `<Name>Extractor`.** In 1.0 the `entity` generator also wrote an
extractor class per object unless the pom listed `extractor`: output the pom did not
declare. The `extractor` generator is now the one entry that writes extractors. A pom that
listed only `entity` and used the extractors adds:

```xml
<generator>
  <classname>com.metaobjects.generator.direct.object.javacode.ExtractorCodeGenerator</classname>
  <args><outputDir>(the entity entry's outputDir)</outputDir></args>
</generator>
```

with the same naming args and `<filters>` as the `entity` entry, so each extractor lands
beside its class. `EmitsObjectExtractors` and the plugin's derivation of it are removed;
neither was something a pom could name.

**A config that declares nothing writes nothing**, and each port has a test that says so:
an empty list, run through the port's gen command or goal, writes zero files. Java and
Kotlin have it in this change (`DeclaresNothingWritesNothingTest`); TypeScript in its change
(`runner-docs-generators.test.ts` for `runGen`, and the CLI's `gen-docs-generators.test.ts`
for `meta gen`: no output file and no `.metaobjects/.gen-state/` write); C# and Python add it
with theirs.

**Supersedes.**

- **Amendment 7**, the docs door's seam: the `docs.generators` list, the `docsSurface`
  marker, the skip in `meta gen`, `ctx.docsDoor` as a door's context, and `meta eject`
  printing `docs: { generators: [...] }`. An owned docs copy is wired into `generators`
  like every other owned copy, and `meta eject` prints that entry. Amendment 7's rulings on
  `shared-model`, `mermaid-er` and `template` stand.
- **ADR-0021 D1** and **ADR-0022 Part 2 D1**: documentation is reached through the gen
  command, not kept out of it. Part 3's dividing test (neutral model pages against the
  per-port api reference) stands as a description of two generators.
- **ADR-0025 D1, D2's defaults, D4 and the per-port commands of D5**: there is no docs
  door. The output tree and the cross-link contract of D2, D3 and D5 stand; they are now
  produced by the declared entries.
- **Amendment 8, the `DocsGenerator` names in the Java and Kotlin engine lists** (the class
  is gone), and **ruling 3's "not a generator"** for the TypeScript site (it is the
  `docs-site` entry above).

**Version.** This ships in 1.1.0 (Maven 8.1.0). Removing a published command is a major by
`docs/compatibility-policy.md`; the number is the maintainer's explicit override of that
policy for this release, recorded here so the CHANGELOG's breaking notice can cite it.

**Open.** Nothing. The C# file name was ruled 2026-10-14: the list lives in
`codegen/Generators.cs`, and `codegen/Program.cs` is a two-line entry point.

### Amendment 10 (2026-10-30) — the contract emitters are stock generators

**Ruling (maintainer).** Amendment 4 item 4 made JSON Schema and OpenAPI recipes and "not a product
surface". Round 7 of the positioning work found the missing emitter was the condition API-first
teams name for adopting, and the "fourth source of truth" objection every time they read it. The
maintainer decided the emitter is the next feature (FR-022).

**The rule.**

1. `contract-schema` (`jsonSchemaFile()`) and `openapi` (`openApiFile()`) are stock generators in
   the catalog, `tier: "neutral"`, `eject: "full"`.
2. They are still reference helpers under Amendment 3: listed, importable, ejectable, gated by
   `verify --codegen`. What the core guarantees has not changed. A defect in one is a defect in a
   reference, not in a core guarantee.
3. One engine, in TypeScript, for all five ports. Their output depends on the model and the `wire`
   setting and never on the port, so a project on any port runs them through the Node `meta` CLI.
   That is ADR-0022's test for a neutral artifact, and the manifest records it as
   `ports: ["typescript"]` with a note.

**Amendment 4 stands** for everything else: writing a generator is the primary path. The two recipes
stay as worked examples of writing one, and say that a stock generator now exists.

**Packaged output.** Two new generators. No existing generator emits different bytes.

### Amendment 11 (2026-11-19) — the core is contracts and conformance kits, and generated code is real code

**Rulings (maintainer, 2026-11-12 and 2026-11-13).** Four points of Amendment 3 are replaced, and
one wording rule is added. Nothing here changes the engine, the `Generator` interface, the
scaffold-and-own contract or the compatibility policy.

1. **The core is the contracts and the conformance kits.** Store-specific code (SQL writers,
   introspectors, drivers, mappings) is a **supported helper**, not core. The first layer of
   Amendment 3's table now reads: the metamodel, loader, canonical format and registry; the
   store-neutral contracts (the expected schema and the guarded update of ADR-0066 §6); the drift
   gates (`meta verify`); prompt render and the reply parser; and the conformance kits that hold
   every port to them. The `ObjectManager` drivers, the `meta migrate` writer and the HTTP adapters
   are supported helpers. A helper still compiles, passes its reference fixtures and is fixed in
   the reference when it is wrong; it is not named in the compatibility promise.
2. **The REST freeze is lifted.** The ruling that generated REST templates outside TypeScript
   are frozen no longer stands. New REST features go to every port.
3. **Parity is capability parity.** The ruling that cross-port parity is not required of helpers no
   longer stands. Every port gets every capability and every refusal of a change unless a ruling or
   an ADR deliberately makes it differ. Parity is capability, not identical output: each port
   still writes its own language's idiom (ADR-0019 Amendment 2), and a difference that is kept is
   recorded in `docs/features/language-differences.md`.
4. **Generated code is real code.** A generator's output is code an adopter ships. They run it as
   shipped, extend it through the hooks a generator provides, or copy the generator with
   `meta eject` and own the copy. Documents about generated code do not call it a starter, a
   starting point or throwaway. (The older word "starting point" for a reference template survives
   only where it names a template an adopter copies to write their own generator.)

**Versions of helpers.** Each helper package carries its own version, and its starting major
reflects its readiness: a stable, proven helper starts at 1.x and a new or unstable one at 0.x
(see ADR-0035 Amendment 6). Helpers graduate to 1.x by readiness.

**Stability labels, not a promise.** New code goes in helper packages at 0.x. A contract-level
addition (new vocabulary) carries an `experimental` label until it is proven in use. The labels are
facts, listed in `docs/features/stability-labels.md`. MetaObjects publishes no new support window or
promise with them; `docs/compatibility-policy.md` stands as written.

**What does not change.** Amendment 3's mechanical test, restated: what the tool guarantees as a
contract is core; what it writes into your repo or a store is a helper. The engine, the layout
and the eject contract stay covered by the compatibility policy.

### Amendment 12 (2026-11-23) — the generator-authoring surface is named, promised and versioned

**Ruling (maintainer, 2026-11-20, the 1.3.0 build plan's answer to the toolkit review's question on
the authoring surface).** Amendment 11 made every generator a supported helper and did not say what
a generator is *written against*. Amendment 4 made writing your own generator the primary path, and
1.3.0 moves every port onto a code writer (ADR-0063) that teams will build on. This amendment names
that surface before the conversions fix its shape by accident.

1. **Each port names a small authoring surface in four roles.** The **generator interface** (what a
   generator implements, what it is handed, what it returns), the **model walk** (the answers about
   the loaded model that are not a single metadata accessor), the **writer** (what lays out the
   emitted text) and the **naming helpers** (the port's spellings of metadata names). The shared
   generator list (`fixtures/generator-registry-conformance/registry.json`) carries a top-level
   `surface` block that names each port's modules by role. That block is the record. A port's
   surface is whatever it lists there, and a change to the list is a change to the surface.
2. **The surface is core, versioned with the port's codegen package.** It joins the scaffold-and-own
   contract in `docs/compatibility-policy.md`. Removing or renaming an exported name is a major for
   that package. Adding one is a minor. Each port pins the exported names with a name-level snapshot
   test, so a change to the surface is a visible diff, never a side effect.
3. **Everything else in the engine is internal.** The eject contract (Amendment 8) is unchanged: an
   owned copy may still import any `engine` member. An engine member outside the surface carries no
   promise and may change in any release. The surface is a subset of the engine, and each port's
   test checks that.
4. **Code that `meta eject` copies is owned code, never surface.** A reference generator's template
   modules are copied into the project with it, and the copy imports them from there. They are the
   project's own code, so promising their shape would promise nothing an adopter relies on. A
   reference copy that reaches its templates by a path inside the packaged engine is a defect in the
   copy, fixed by importing the copied module, not by adding the path to the surface.
5. **A generator declares what it provides in one place.** Some generators answer questions another
   part of the tool asks: whether it mounts routes, whether it emits the query helpers or the names
   artifact. A generator states this in one documented declaration that is part of the generator
   interface. It does not set a flag named after one of the packaged generators. A consumer of the
   answer (another generator, a gate, the docs generators) reads the declaration and never matches a
   generator by its name, so a team's own generator that provides the same thing is seen the same
   way.

**What does not change.** The `Generator` interface's role in the scaffold-and-own contract, the
eject contract and its tests, the layout, and Amendment 11's line between core and helpers. What a
generator *emits* stays a helper; what a generator is *written against* is core.

**Per port.** The plan's T7 rows carry this out: TypeScript (its `engine` entry and the name-level
snapshot, the reference copies' template imports, and the marker flags replaced by the declaration),
Python, C# (as a public API baseline), Java and Kotlin (the shared SPI and both writers) and Rust
(ADR-0065 Amendment 5). The compatibility statement follows in ADR-0035 Amendment 7.

### Amendment 13 (2027-01-02) — retiring unused stock generators and the bar for adding new ones

**Ruling (the project owner, 2027-01-02).** Four unused or redundant stock generators are retired,
and a standing rule governs every future stock generator:

1. **Four stock generators are retired in the next minor release (1.5.0 / Maven 8.5.0):**
   - **Java `html-docs`** (`MetaDataHtmlDocumentationGenerator`, `metaobjects-codegen-base`) —
     deprecated now (`@Deprecated(since = "8.4.2", forRemoval = true)` with one runtime warning
     per run) and removed in **Maven 8.5.0**. Replaced by `metamodel-docs`
     (`MetamodelDocsGenerator`).
   - **Java `ai-docs`** (`MetaDataAIDocumentationGenerator`, `metaobjects-codegen-base`) —
     deprecated now (`@Deprecated(since = "8.4.2", forRemoval = true)` with one runtime warning
     per run) and removed in **Maven 8.5.0**. Replaced by `metamodel-docs`
     (`MetamodelDocsGenerator`).
   - **Java `plantuml`** (`PlantUMLGenerator`, `metaobjects-codegen-plantuml`) — deprecated now
     (`@Deprecated(since = "8.4.2", forRemoval = true)` with one runtime warning per run) and
     removed in **Maven 8.5.0**. Replaced by the model diagrams of `docs-site`
     (`DocsSiteGenerator`); `docs-site` builds an interactive HTML model explorer and does not
     write a plain `.puml` file. Projects that still need `.puml` output can eject `plantuml`
     before 8.5.0 to keep owning it.
   - **TypeScript `prompt-render`** — consolidated under `render-helper` (handled in a separate
     change), matching the other five ports where `render-helper` already covers both
     `template.output` and `template.prompt`, and removed in **1.5.0**.
2. **Standing rule for new stock generators.** **No new stock generator ships in MetaObjects
   without a real application that needs it.** Teams that need an output no stock generator writes
   author their own generator against the port's authoring surface (Amendment 4 and Amendment 12);
   a generator enters the stock catalog only once a real application proves the need.

**Migration behaviour.** In the 1.4 / 8.4 line the three Java generators keep emitting the exact
same files as before and print one warning line per configured generator per run naming the
replacement and Maven 8.5.0. A build that does not configure them prints nothing new. An ejected
copy lives in the adopter's own package, belongs to that project, and does not warn.

**Compatibility.** Stock generators are reference helpers (Amendment 3 and Amendment 11), not part
of the generator-authoring surface promised by `docs/compatibility-policy.md` (Amendment 12).
Warning in a patch release and removing in the next minor release (1.5.0 / Maven 8.5.0) preserves
the compatibility contract.
